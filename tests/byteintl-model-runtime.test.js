import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CancellationController,
  OpenAICompatibleEngine
} from "../packages/runtime/src/index.ts";
import {
  createFetchModelTransport
} from "../apps/runtime/src/fetch-model-transport.mjs";
import {
  runtimeProfileToDynamicEntry
} from "../extensions/dev.langchain-chat/runtime-user-model-store.js";
import {
  buildByteIntlRequestPayload,
  createByteIntlAdapter,
  normalizeByteIntlAdapterConfig
} from "../extensions/dev.byteintl-model/byteintl-adapter.js";
import {
  installByteIntlModelProfile
} from "../extensions/dev.byteintl-model/install-profile.mjs";
import {
  activateRuntimePlugin
} from "../extensions/dev.byteintl-model/runtime.js";
import {
  activateRuntimePlugin as activateAccountModel,
  batchByteIntlStream
} from "../extensions/dev.byteintl-model/model-provider.js";

const resources = [];

function config(overrides = {}) {
  return {
    upstreamUrl: "https://aidp.byteintl.net/api/modelhub/online/v2/crawl",
    model: "gpt-6-astra",
    host: "127.0.0.1",
    port: 0,
    timeoutMs: 5_000,
    defaultMaxTokens: 500,
    ...overrides
  };
}

async function startAdapter(options = {}) {
  const adapter = createByteIntlAdapter({
    config: config(options.config),
    fetchImpl: options.fetchImpl
  });
  resources.push(() => adapter.stop());
  return {
    adapter,
    ...(await adapter.start())
  };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const dispose of resources.splice(0).reverse()) {
    await dispose();
  }
});

describe("ByteIntl Runtime model adapter", () => {
  it("preserves streaming requests and injects the AK only at the upstream boundary", async () => {
    let observed = null;
    const fetchImpl = vi.fn(async (url, init) => {
      observed = {
        url: new URL(url),
        init,
        payload: JSON.parse(init.body)
      };
      return new globalThis.Response(JSON.stringify({
        choices: [{
          message: { role: "assistant", content: "2" },
          finish_reason: "stop"
        }],
        usage: { prompt_tokens: 10, completion_tokens: 1 }
      }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-tt-logid": "upstream-log-id"
        }
      });
    });
    const { url } = await startAdapter({ fetchImpl });

    const response = await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: "Bearer private-ak",
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: "client-model",
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: "user", content: "What is 1+1?" }]
      })
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      choices: [{
        message: { content: "2" },
        finish_reason: "stop"
      }]
    });
    expect(response.headers.get("x-tt-logid")).toBe("upstream-log-id");
    expect(observed.url.origin + observed.url.pathname).toBe(
      "https://aidp.byteintl.net/api/modelhub/online/v2/crawl"
    );
    expect(observed.url.searchParams.get("ak")).toBe("private-ak");
    expect(observed.init.headers).not.toHaveProperty("authorization");
    expect(observed.init.headers["x-tt-logid"]).toMatch(/^[a-f0-9]{32}$/);
    expect(observed.payload).toMatchObject({
      model: "gpt-6-astra",
      stream: true,
      max_tokens: 500,
      messages: [{
        role: "user",
        content: [{ type: "text", text: "What is 1+1?" }]
      }]
    });
    expect(observed.payload.stream_options).toEqual({ include_usage: true });
  });

  it("preserves tool messages and configured max tokens", () => {
    const payload = buildByteIntlRequestPayload({
      stream: true,
      max_tokens: 128,
      messages: [
        { role: "assistant", content: null, tool_calls: [{ id: "call-1" }] },
        { role: "tool", tool_call_id: "call-1", content: "result" }
      ]
    }, normalizeByteIntlAdapterConfig(config()));

    expect(payload).toMatchObject({
      stream: true,
      max_tokens: 128,
      messages: [
        { role: "assistant", content: null, tool_calls: [{ id: "call-1" }] },
        { role: "tool", tool_call_id: "call-1", content: "result" }
      ]
    });
  });

  it("removes usage stream options for Gemini and explicit non-streaming requests", () => {
    const input = { stream: true, stream_options: { include_usage: true },
      messages: [{ role: "user", content: "hello" }] };
    expect(buildByteIntlRequestPayload(input, config({ model: "gemini-3.1-flash-lite" })))
      .toMatchObject({ stream: true });
    expect(buildByteIntlRequestPayload(input, config({ model: "gemini-3.1-flash-lite" })))
      .not.toHaveProperty("stream_options");
    expect(buildByteIntlRequestPayload({ ...input, stream: false }, config()))
      .toMatchObject({ stream: false });
    expect(buildByteIntlRequestPayload({ ...input, stream: false }, config()))
      .not.toHaveProperty("stream_options");
  });

  it("batches actual upstream chunks before completion and cancels a blocked upstream reader", async () => {
    let cancelled = false;
    const frames = Array.from({ length: 100 }, (_, i) =>
      `data: {"choices":[{"delta":{"content":"${i}你好"}}]}\n\n`);
    const body = new ReadableStream({
      start(controller) { for (const frame of frames) controller.enqueue(Buffer.from(frame)); },
      cancel() { cancelled = true; }
    });
    const controller = new AbortController();
    const iterator = batchByteIntlStream(body, controller.signal)[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    expect(first.value.toString("utf8")).toBe(frames.join(""));
    controller.abort();
    await expect(iterator.next()).rejects.toThrow();
    expect(cancelled).toBe(true);
  });

  it("forwards split UTF-8 SSE before upstream completion and redacts a credential split across chunks", async () => {
    let release, upstreamClosed = false;
    const gate = new Promise(resolve => { release = resolve; });
    const initial = Buffer.from('data: {"choices":[{"delta":{"content":"你好🙂"}}]}\n\n');
    const offset = initial.indexOf(Buffer.from("你")) + 1;
    const fetchImpl = vi.fn(async () => new globalThis.Response(new ReadableStream({
      async start(controller) {
        controller.enqueue(initial.subarray(0, offset));
        controller.enqueue(initial.subarray(offset));
        controller.enqueue(Buffer.from('data: {"choices":[{"delta":{"content":"private-'));
        await gate;
        controller.enqueue(Buffer.from('ak"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
        upstreamClosed = true; controller.close();
      }
    }), { status: 200, headers: { "content-type": "text/event-stream" } }));
    const { url } = await startAdapter({ fetchImpl });
    const response = await fetch(`${url}/v1/chat/completions`, {
      method: "POST", headers: { authorization: "Bearer private-ak", "content-type": "application/json" },
      body: JSON.stringify({ stream: true, messages: [{ role: "user", content: "hello" }] })
    });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("content-length")).toBeNull();
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let text = "";
    try {
      while (!text.includes("\n\n")) {
        const chunk = await reader.read();
        expect(chunk.done).toBe(false);
        text += decoder.decode(chunk.value, { stream: true });
      }
      expect(text).toContain("你好🙂");
      expect(upstreamClosed).toBe(false);
    } finally { release(); }
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    expect(text).toContain("[REDACTED]");
    expect(text).not.toContain("private-ak");
    expect(text).toContain("[DONE]");
  });

  it("aborts the upstream stream when the downstream reader cancels", async () => {
    let aborted;
    const disconnected = new Promise(resolve => { aborted = resolve; });
    const fetchImpl = vi.fn(async (_url, init) => new globalThis.Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from('data: {"choices":[{"delta":{"content":"waiting"}}]}\n\n'));
        init.signal.addEventListener("abort", () => {
          aborted(); controller.error(new Error("upstream cancelled"));
        }, { once: true });
      }
    }), { status: 200, headers: { "content-type": "text/event-stream" } }));
    const { url } = await startAdapter({ fetchImpl });
    const response = await fetch(`${url}/v1/chat/completions`, {
      method: "POST", headers: { authorization: "Bearer private-ak", "content-type": "application/json" },
      body: JSON.stringify({ stream: true, messages: [{ role: "user", content: "hello" }] })
    });
    const reader = response.body.getReader();
    await reader.read(); await reader.cancel();
    await disconnected;
    expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it("adapts Gemini union tool types without losing tools, constraints or literal values", () => {
    const literal = { type: ["literal", "values"] };
    const input = {
      messages: [{ role: "user", content: "hello" }],
      tools: [{
        type: "function",
        function: {
          name: "modelsManage",
          description: "Manage models",
          parameters: {
            type: "object",
            required: ["action"],
            properties: {
              action: { type: "string", enum: ["list", "configure"] },
              data: {
                type: ["object", "string"],
                description: "Configuration object or serialized JSON",
                default: literal,
                examples: [literal],
                properties: { value: { type: ["number", "string"], minimum: 0 } }
              },
              batch: { type: "array", items: { type: ["object", "string"] } }
            }
          }
        }
      }, { type: "function", function: { name: "other", parameters: { type: "object" } } }]
    };
    const before = structuredClone(input);
    const payload = buildByteIntlRequestPayload(input, config({ model: "gemini-3.1-flash-lite" }));
    expect(payload.tools.map(tool => tool.function.name)).toEqual(["modelsManage", "other"]);
    expect(payload.tools[0].function.parameters).toMatchObject({
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["list", "configure"] },
        data: {
          description: "Configuration object or serialized JSON",
          default: literal,
          examples: [literal],
          anyOf: [{ type: "object" }, { type: "string" }],
          properties: { value: { minimum: 0, anyOf: [{ type: "number" }, { type: "string" }] } }
        },
        batch: { items: { anyOf: [{ type: "object" }, { type: "string" }] } }
      }
    });
    expect(payload.tools[0].function.parameters.properties.data).not.toHaveProperty("type");
    expect(input).toEqual(before);
    expect(buildByteIntlRequestPayload(input, config()).tools).toEqual(before.tools);
  });

  it("preserves an existing anyOf when adapting a Gemini type union", () => {
    const payload = buildByteIntlRequestPayload({
      messages: [{ role: "user", content: "hello" }],
      tools: [{ type: "function", function: {
        name: "union",
        parameters: {
          type: ["object", "string"],
          anyOf: [{ type: "object", required: ["id"] }, { type: "string", minLength: 1 }]
        }
      } }]
    }, config({ model: "gemini-3.1-flash-lite" }));
    expect(payload.tools[0].function.parameters).toEqual({
      anyOf: ["object", "string"].map(type => ({
        type,
        anyOf: [{ type: "object", required: ["id"] }, { type: "string", minLength: 1 }]
      }))
    });
  });

  it("provides default account assistant instructions while preserving custom system prompts", async () => {
    let provider;
    const fetchImpl = vi.fn(async () => new globalThis.Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchImpl);
    const registration = activateAccountModel({
      credentials: {
        endpoint: "https://aidp.byteintl.net/api/modelhub/online/v2/crawl",
        env: { BYTEINTL_AK: "test-only-ak" }
      },
      models: { registerProvider(value) { provider = value; return { dispose() {} }; } }
    });
    resources.push(() => registration.dispose());
    const ctx = { abortSignal: new AbortController().signal };
    await provider.request({
      model: "gemini-3.1-flash-lite",
      messages: [
        { role: "user", content: "<available_skills>reference only</available_skills>" },
        { role: "user", content: "hello" }
      ]
    }, ctx);
    const firstPayload = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(firstPayload.messages[0]).toMatchObject({ role: "system" });
    expect(firstPayload.messages[0].content[0].text).toContain("For a greeting, greet the user without using tools.");
    expect(firstPayload.messages.at(-1).content).toEqual([{ type: "text", text: "hello" }]);
    await provider.request({
      model: "gemini-3.1-flash-lite",
      messages: [{ role: "system", content: "Custom instructions" }, { role: "user", content: "hello" }]
    }, ctx);
    const secondPayload = JSON.parse(fetchImpl.mock.calls[1][1].body);
    expect(secondPayload.messages).toHaveLength(2);
    expect(secondPayload.messages[0].content).toEqual([{ type: "text", text: "Custom instructions" }]);
    await provider.request({
      model: "gpt-5.6-sol",
      stream: true, stream_options: { include_usage: true },
      messages: [{ role: "user", content: "hello" }],
      tools: [{ type: "function", function: {
        name: "modelsManage",
        parameters: { type: "object", properties: { data: { type: ["object", "string"] } } }
      } }]
    }, ctx);
    const gptPayload = JSON.parse(fetchImpl.mock.calls[2][1].body);
    expect(provider.models.every(model => model.supportsStreaming === true)).toBe(true);
    expect(gptPayload.model).toBe("gpt-5.6-sol");
    expect(gptPayload.stream).toBe(true);
    expect(gptPayload.stream_options).toEqual({ include_usage: true });
    expect(fetchImpl.mock.calls[2][1].headers.accept).toBe("text/event-stream");
    expect(gptPayload.tools[0].function.parameters.properties.data.type).toEqual(["object", "string"]);
  });

  it("serves a complete turn to the existing OpenAI-compatible Engine", async () => {
    const fetchImpl = vi.fn(async () => new globalThis.Response(JSON.stringify({
      choices: [{
        message: { role: "assistant", content: "2" },
        finish_reason: "stop"
      }],
      usage: { prompt_tokens: 8, completion_tokens: 1 }
    }), {
      status: 200,
      headers: { "content-type": "application/json" }
    }));
    const { url } = await startAdapter({ fetchImpl });
    const engine = new OpenAICompatibleEngine({
      endpoint: `${url}/v1/chat/completions`,
      apiKey: "private-ak",
      model: "gpt-6-astra",
      transport: createFetchModelTransport()
    });
    const events = [];

    for await (const event of engine.streamTurn({
      runId: "run-byteintl",
      attemptId: "attempt-byteintl",
      turn: 1,
      messages: [{ role: "user", content: "What is 1+1?" }],
      tools: [],
      model: {
        providerId: "byteintl",
        modelId: "gpt-6-astra"
      },
      signal: new CancellationController().signal
    })) {
      events.push(event);
    }

    expect(events).toEqual([
      expect.objectContaining({
        type: "model.request",
        request: expect.objectContaining({
          providerId: "byteintl",
          modelId: "gpt-6-astra",
          stream: true
        })
      }),
      { type: "message.delta", delta: "2" },
      {
        type: "model.usage",
        usage: expect.objectContaining({
          inputTokens: 8,
          outputTokens: 1
        })
      }
    ]);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("redacts the AK from upstream error responses and health output", async () => {
    const fetchImpl = vi.fn(async () => new globalThis.Response(JSON.stringify({
      error: { message: "credential private-ak was rejected" }
    }), {
      status: 401,
      headers: { "content-type": "application/json" }
    }));
    const { url } = await startAdapter({ fetchImpl });

    const health = await (await fetch(`${url}/health`)).text();
    expect(health).not.toContain("private-ak");

    const response = await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: "Bearer private-ak",
        "content-type": "application/json"
      },
      body: JSON.stringify({
        messages: [{ role: "user", content: "hello" }]
      })
    });
    const body = await response.text();

    expect(response.status).toBe(401);
    expect(body).toContain("[REDACTED]");
    expect(body).not.toContain("private-ak");
  });

  it("rejects unauthenticated loopback model requests", async () => {
    const fetchImpl = vi.fn();
    const { url } = await startAdapter({ fetchImpl });

    const response = await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: "hello" }]
      })
    });

    expect(response.status).toBe(401);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects credentials in upstream URLs and non-loopback listeners", () => {
    expect(() => normalizeByteIntlAdapterConfig(config({
      upstreamUrl: "https://aidp.byteintl.net/crawl?ak=inline-secret"
    }))).toThrow("must not contain credentials");
    expect(() => normalizeByteIntlAdapterConfig(config({
      host: "0.0.0.0"
    }))).toThrow("must listen on a loopback host");
  });

  it("starts and disposes through the Runtime Plugin API", async () => {
    const logs = [];
    const contribution = await activateRuntimePlugin({
      config: {
        adapter: config(),
        fetchImpl: vi.fn()
      },
      log(level, message) {
        logs.push({ level, message });
      }
    });
    resources.push(() => contribution.dispose());

    expect(logs).toEqual([
      expect.objectContaining({
        level: "info",
        message: expect.stringContaining("ByteIntl model adapter listening")
      })
    ]);
    expect(JSON.stringify(logs)).not.toContain("private-ak");
  });
});

describe("ByteIntl Runtime model profile installer", () => {
  it("upserts a credential-free profile without removing existing profiles", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zion-byteintl-profile-"));
    resources.push(() => rm(directory, { recursive: true, force: true }));
    const profilePath = join(directory, "model-profiles.json");
    await writeFile(profilePath, JSON.stringify({
      version: 1,
      profiles: [{
        id: "existing",
        providerType: "openai",
        endpoint: "https://models.example/chat",
        model: "existing-model"
      }]
    }));
    await installByteIntlModelProfile({
      profilePath,
      adapterUrl: "http://127.0.0.1:8771/v1/chat/completions"
    });
    await installByteIntlModelProfile({
      profilePath,
      label: "Updated Astra",
      maxOutputTokens: 1024
    });

    const raw = await readFile(profilePath, "utf8");
    const store = JSON.parse(raw);
    expect(store.profiles).toEqual([
      expect.objectContaining({ id: "existing", model: "existing-model" }),
      expect.objectContaining({
        id: "workbench.user.dynamic.gpt-6-astra",
        label: "Updated Astra",
        providerId: "user.dynamic",
        providerType: "openai",
        endpoint: "http://127.0.0.1:8771/v1/chat/completions",
        model: "gpt-6-astra",
        credentialRequired: true,
        maxOutputTokens: 1024
      })
    ]);
    expect(raw).not.toContain("private-ak");
    expect(raw).not.toContain('"ak"');
    expect(runtimeProfileToDynamicEntry(store.profiles[1])).toMatchObject({
      id: "gpt-6-astra",
      config: {
        label: "Updated Astra",
        url: "http://127.0.0.1:8771/v1/chat/completions",
        modelName: "gpt-6-astra",
        _runtimeBacked: true,
        _credentialConfigured: false
      }
    });
  });
});
