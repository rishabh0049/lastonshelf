# Product requirements

## Problem and users

An outage can isolate multiple counters that take orders for later fulfillment from the same stock pool. A stock snapshot copied to each counter can let several cashiers promise the last item. Calling a central server on every checkout makes every disconnected counter unavailable. LastOnShelf gives each counter an explicit quantity it can sell offline. Where the manager places those rights affects how many orders the store can accept.

| User    | Workflow                                                                                                  | Expected result                                                                                                                                                                     |
| ------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manager | Create a synthetic workspace, enroll named counters, allocate free units, check inventory and sync status | See free units, outstanding budgets and confirmed sales with a server revision. Last contact is labeled. Outstanding budgets may include sales made offline.                        |
| Cashier | Open a provisioned counter, add items, commit a basket and view a receipt                                 | The whole basket commits locally when its wallet covers every line. An insufficient line declines the whole basket and identifies the SKU and local quota.                          |
| Cashier | Reopen a provisioned counter during an outage, then reconnect                                             | The wallet and accepted receipts survive a reload with intact storage. An accepted receipt shows pending sync until the server confirms it.                                         |
| Manager | Investigate stale data or a replaced terminal                                                             | See last successful contact, quarantined rights and any reconciliation issue that reached the server. A pending count is shown as known only on the device or in the simulator.     |
| Judge   | Replay a fixed demand schedule with and without rights                                                    | See accepted, refused and excess units for each run, a timeline and a reproducible seed. Real checkout uses isolated profile storage, separate from virtual counters in the replay. |

Suggested cashier copy for a quota shortage is “This counter can sell 0 more units right now.” A manager can show “All opening stock sold” when posted sales account for all opening units. An empty counter wallet alone cannot support that conclusion.

## Scope

| Priority | Deliverables                                                                                                                                                                                                                                                                                  |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0       | One store per synthetic workspace, enrolled terminals, immutable opening stock, explicit allocation, multi-SKU local checkout, receipts, durable outbox, retryable HTTP sync, ledger, seeded failure replay and the three-counter demo. Independently verify stock conservation and recovery. |
| P1       | Compare adaptive allocation against equal and historical baselines. Add inventory reconstruction in the manager view, a read-only investigation assistant and direct strategy comparison in the replay UI. Publish scoped benchmark results.                                                  |
| P2       | Local-network hub with an exclusive inventory budget, verified rights surrender and transfer, physical counting during sales, multiple warehouses and a separately published SDK.                                                                                                             |

Out of scope for this release are payments, accounting, offline returns, restocks after opening, automatic corrections, arbitrary public catalogs and defense against tampered or cloned terminal wallets. The P0 online checkout uses the same terminal wallet and posting path as offline checkout.

The public demonstration has a finite lifetime command history. New manager mutations stop after 2,048 recorded commands per workspace, and a terminal stops accepting new server operations after 64 persisted reconciliation rejections. Exact retries continue to return their historical outcomes. Affected terminals retain unresolved local receipts for manager review. The limits bound synthetic workspace abuse without releasing outstanding selling rights.

## Measurable quality scenarios

Targets apply to the named fixtures and test environments. Record observed results in the release.

| Scenario                                                                  | Proposed release evidence                                                                                                                                                                                                      |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Two isolated profiles, one unit, a real network outage                    | Exactly one local acceptance, one quota refusal and one posted sale after reconnection and replay. Verify the second profile sees the same catalog but has zero rights.                                                        |
| Two tabs on the same profile race for one local unit                      | Exactly one committed receipt, one outbox row and zero remaining rights. Repeat with independent browser contexts to prove enrollment separation.                                                                              |
| One multi-SKU basket has an insufficient line or a forced storage failure | Zero net changes to wallets, receipts, outbox and device sequence. A replay of a committed checkout ID returns the original receipt once.                                                                                      |
| Network recovers while a terminal stays open                              | Automatic sync starts within 5 seconds of a successful reconnect signal under the browser fixture. A healthy local run drains 20 queued sales within 10 seconds on the reference setup. Record configuration and actual times. |
| A provisioned browser with an installed shell restarts offline            | A saved receipt and its pending status remain visible. An intact wallet still works. A fresh or cleared profile requires online provisioning.                                                                                  |
| Replayed uploads, shuffled valid events and interrupted pulls             | Terminal and server converge after finite writes and successful delivery. Exactly one server effect for each accepted sale and one local credit for each grant.                                                                |
| Independent workspaces and sessions                                       | Cross-workspace reads and writes are denied. Replays and assistant requests have bounded inputs. A disconnected workspace cannot block unrelated workspaces.                                                                   |
| Demo admission and temporary manager unavailability                        | Concurrent admissions respect workspace and unbound-session ceilings. An existing manager can retry the same workspace. Expired unused invitations free slots without releasing rights.                                          |
| User-facing checkout latency                                              | Provisional target of p95 below 250 ms for a 5-line local basket over at least 100 operations on the declared browser and machine. Include commit time and report environment.                                                 |

## AI features

**Allocation** estimates demand for a fixed offline horizon from attempts, including quota refusals. Compare equal allocation, cumulative historical mean, trailing mean and exponentially weighted mean using identical held-out demand and starting stock. Use a chronological training cutoff for each run, deterministic tie-breaking, and allocate recommendations only from confirmed free units. An operator can approve the complete preview in a single atomic command or use an individual recommendation in the manual grant form. Approval rejects a stale inventory revision and a retry of the same command returns the original result. Demonstrate one predeclared workload with skew and one with a demand shift. Report the winner even if the equal or historical baseline wins. [Rolling-origin evaluation](https://otexts.com/fpptr/tscv.html)

**Investigation** answers questions such as “Why can’t Counter B sell SKU-1?” The service computes an authorized fact set at a committed revision and attaches the required citations to the available answer options. The configured GPT provider receives the question, bounded facts, options and known unknowns, and picks one supported option. Render the answer, quantities and citations from server facts. Provide a deterministic investigation response for model outages, quota exhaustion, invalid output or insufficient evidence. The assistant cannot allocate rights, edit stock or infer pending sales it cannot observe. Live GPT answers require a local repository setup and a server-side API key. The public sandbox stays in verified-facts mode.

## Demo

1. Replay one unit and three disconnected counters attempting to sell it. Give the naive strategy the same cached opening balance at each counter and give only one counter a right in the escrow strategy. Show receipts or refusals per counter and count excess units before reconciliation.
2. Open actual provisioned terminal profiles, disconnect them, sell from the holder, reload, then restore connectivity and replay the same upload. Show the cloud ledger’s single posted sale.
3. Replay a larger demand schedule with allocation strategies side by side. If the assistant ships, open a ledger investigation and follow its references to the recorded events.

This workflow is a product hypothesis. Relevant prior work includes documented offline POS behavior and a POS design that uses peer-to-peer synchronization. The hackathon demonstration tests a specific shared-pool workflow and uses synthetic orders. [Shopify POS offline features](https://help.shopify.com/en/manual/sell-in-person/shopify-pos/selling-offline/offline-features), [Ditto POS](https://www.ditto.com/solutions/point-of-sale)
