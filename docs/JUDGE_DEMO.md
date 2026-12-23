# LastOnShelf judge walkthrough

**Claim:** Two disconnected counters cannot both sell the last unit when only one counter owns the selling right. Confirming a retried receipt does not post it twice. The stock bound assumes trusted profiles with intact browser storage.

> **Note:** The public sandbox runs on Render's free tier and sleeps after 15 idle minutes. Waking takes about a minute, so open it before starting a demo or recording.

Open the public sandbox at [https://lastonshelf.onrender.com](https://lastonshelf.onrender.com), or run Node.js and the PostgreSQL server binaries locally:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm build
corepack pnpm demo
```

Open [localhost:3000](http://localhost:3000). Checkout, replay and verified-facts investigation work on the public URL and in the no-key local demo.

Live GPT answers need a local setup of this repository and a server-side API key. They are not available on the public Render URL. To record GPT:

1. Create a free key in [GroqCloud](https://console.groq.com/keys).
2. Put `AI_PROVIDER=groq`, `GROQ_API_KEY` and `AI_MODEL=openai/gpt-oss-20b` in the ignored local `.env`.
3. Run `corepack pnpm test:ai`, then `corepack pnpm demo:ai` instead of `demo`.

The key stays on your machine. Judges can run the core demo without it. Full setup steps are in the [README AI section](../README.md#ai-features).

## 1. Replay the failure

Open **Replay Lab**, choose **Last unit · network outage**, enter seed **42**, and click **Run replay**. Show why all three stale snapshots accept the same unit: **3 accepted, 2 excess**. With selling rights, show **1 accepted, 2 refused, 0 excess**. This replay is simulated.

## 2. Prove it in real browser profiles

1. In Inventory, **Start single-unit demo** and make two invitations, **Counter A** and **Counter B**. Enroll the two counters in separate browser profiles on `/terminal/`; two tabs in the same profile share a wallet. Keep the manager online.
2. Refresh Inventory and grant the one Trail Bottle to **Counter A**. On both terminals, click **Sync now** and wait for **Offline shell ready**. Counter A should show **1 available here** and Counter B **0 available here**.
3. Use DevTools Network → **Offline** in each terminal, leaving the manager connected. Submit a one-unit basket at each counter. Show Counter A's **Pending sync** receipt and Counter B's quota refusal. Reload Counter A while still offline; the receipt remains. The manager still sees **0 posted** and **1 outstanding**. If recording GPT, run the first question below now.
4. Restore the terminal connections, wait for **Confirmed**, then refresh Inventory. Show **1 posted**, **0 outstanding**, and exactly one posted receipt event. Repeat the GPT question to show the new count. The Playwright [offline tests](../tests/e2e/offline.spec.ts) additionally drop an upload response after PostgreSQL commits and assert that the retry does not post twice.

## 3. Show what the manager can explain

On the public sandbox, or in a local demo without a key, click **Investigate** to display the recorded evidence. Live GPT questions need the local setup above. With GPT enabled, select **Trail Bottle** and **Entire store**. Ask **How many Trail Bottle units have posted as confirmed sales?** before and after the reconnect. The answer changes from **0** to **1** at a newer revision. Select **Counter A**, ask **What did the recorded grant to Counter A reserve for Trail Bottle?**, and open the **Event** link to the original grant, even after the receipt posted.

## 4. Demonstrate forecast-based allocation

In a fresh manager profile, start a **retail workspace** and enroll two counters. Refresh Inventory, choose **Trail Bottle** in **Forecast item**, select a strategy and click **Preview allocation**. Show the proposed quantities, seed and revision, then click **Approve and allocate all**. The grants move the corresponding free stock into outstanding rights together. Sync both counters to see their individual balances. If another manager action changes the store revision before approval, generate a fresh preview.

In Replay Lab, run the demand-shift evaluation to compare allocation strategies on the same held-out synthetic demand. The forecast inputs are illustrative synthetic demand.

## Submission

Provide the public repository URL plus a runnable source release or a tested HTTPS sandbox link. Include a short recording or the evidence format your organizer specifies. Use the actual GfG invite for the cohort deadline and accepted uploads. Keep the redacted Codex evidence separate from public source, and do not include API keys, `.env`, or unrelated chats. See [delivery](DELIVERY.md) and [verification](VERIFICATION.md) for the verified release and submission details.
