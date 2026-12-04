# ADC terminal migration

Status: implementation design; no production cutover.

Reuse the terminal manager and xterm interaction surfaces. Replace physical
device connectivity with a provider-backed resource and session service. Keep
Zioon's managed sandbox provider and its persistent-home, pause and generation
semantics.

## Separate execution planes

Agent files and commands use ADC invocation, approval and receipt APIs.
Interactive users use a separately authorized Workspace session with short-lived
tickets. Tool execution authority cannot automatically create an interactive
terminal. Workspace bytes do not become permanent tool receipts.

The public Workspace contract supports explicit create/list/attach/input/resize/
detach/close, node generation and bounded output replay. Do not replay pending
stdin after reconnection. `shell.exec` and pipe mode cannot satisfy a PTY contract.

## Device backend

The first terminal backend may hold a loopback local-tools PTY/SSH connection on
the ADC Node. Browser/cloud transport disconnection does not implicitly close
that upstream connection. Backend or Node restart invalidates old generations
unless the original process can be positively identified.

Only configured loopback services and documented session operations are
available. No arbitrary HTTP/TCP proxy is introduced. SSH credentials and host
key trust stay with the device owner and local backend.

## Rollout

Enroll one resource, then enable file/command tools, then Workspace. Existing
legacy sessions drain on the original backend. Remove old Connector consumers
only after file, terminal, plugin/Skills/development, Mobile/CLI and scheduled
work have passed their respective gates.

Feature disablement affects new work, not the identity of existing invocations.
The existing production release stays active until user acceptance.
