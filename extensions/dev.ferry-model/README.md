# Ferry account model plugin

Packages eight verified Ferry model IDs for the account extension runtime. Build with
`node scripts/package-account-ferry-model.mjs --out <new-file.json>`.

The selected execution device must already run the OpenAI-compatible Ferry shim at
`http://127.0.0.1:8782/v1/chat/completions`. The plugin reuses that service and needs no
client-side API key. Installing it does not install or restart the shim or Connector.
This candidate was validated on the existing 207 service through the local Workbench.

Upstream model IDs ending in `[1m]` use the local suffix `-1m` to remain compatible
with installed Host discovery schemas. The plugin maps the exact upstream ID before
each request. Image and context defaults come from Ferry's current model directory.

Responses retain upstream SSE bytes, including tool deltas, through a bounded live
queue. Cancellation propagates to the shim fetch. The existing shim's parameter
semantics remain unchanged: it forwards temperature and output budgets, but does
not forward OpenAI `reasoning_effort`. An editable setting does not establish that
the upstream implements it.

This is a local test candidate, not a production release. See
`BYTEINTL-ADC-20261128/图片开关与Ferry接入验收.md` in the workspace for evidence.
