# ADC execution resources

Status: local candidate. ADC-authorized directories are registered on use without
an additional account or terminal permission switch.

Zioon owns account authorization, Run admission, document ownership and managed
workspaces. ADC owns physical-device access and durable device invocation. The
resource router must keep these identities distinct.

Admission checks current ADC grants, account ownership, connection generation and
resource lifecycle. The former account/resource rollout stages and their
configuration APIs were removed on 2026-11-27. Historical rollout rows are ignored.

## Resource identity

An ADC resource is registered for one Zioon space and user. Its immutable identity
contains ADC origin, node, root, exposed root path and platform. Editing its
destination requires a new revision and cannot retarget an admitted Run.

The client submits a resource binding ID and revision. Admission resolves that
binding and stores the complete target on the Run. Tools revalidate the stored
revision, the caller's current policy and ADC's current discovery. An account
default or another tab's selected device never retargets an existing Run.

Omitted targets retain managed-workspace routing. Existing Node/session targets
retain legacy routing. ADC failure never selects a managed or legacy substitute.
The final routed invocation preserves the resource fingerprint in receipt hashes.

## Shared documents

Content scope identifies where the document and Run live. The caller's own
Runtime supplies resources and OAuth authority. ADC routing is installed in the
shared RuntimeToolBroker options so content brokers use the same provider with
the original Run store. Removing content scope to bypass document authorization
is prohibited.

Resource authorization and document authorization precede both dispatch and
cached-result replay. The returned ADC receipt must still be available under the
current ADC connection and match the original node, tool and invocation.

## Invocation continuity

Persist stable Zioon tool identity, resource revision and ADC idempotency before
submission. After submission, persist the ADC invocation/job IDs. Pending or
approval-required results are not terminal tool receipts.

Use the V1 beforeTool controller pause/replace-tool-result contract to suspend
the original step and resume the original operation. Do not derive the ADC key
from a hook idempotency key that changes on resume. Persist the real tool receipt
in the original Run store before replacing the result.

Stopping HTTP waiting does not cancel a device operation. Once dispatched,
cancellation requests ADC cancellation and retains an unknown outcome unless a
terminal result proves the outcome. Backend switches never repeat commands.

## OAuth and state

The existing official plugin and the provider share one account-scoped connection
service. Credential selection never comes from model arguments. Connection
mutation uses a host-provided transaction/lock or version compare-and-swap;
long-running task waits do not hold that lock.

Credentials remain private Runtime state. Resource records, Run targets, logs and
receipts contain no tokens. Bundled vendor code is generated from the reviewed
ADC source, not manually edited.
