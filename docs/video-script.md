# Demo video script (AC13)

Length: **1:50 planned**. The contest asks for 1 to 2 minutes. Never exceed 2:00.

## Rules for the video

- Your own screen recording, voice and editing.
- No music or images unless you have permission to use them.
- Do not change the Relate or Neo4j logo.
- Upload so that judges can watch without a login or payment (for example YouTube **unlisted** or public).

## Before you record

1. Use a **Guest window** in Chrome or Edge. It hides your bookmarks, extensions, name and history, and starts with the fresh demo persona. If the app does not open there, use a new, empty browser profile.
2. Turn on Do Not Disturb. Close other tabs, including other Lockout tabs (only one tab can open the graph).
3. Open the live link (or `npm run dev` and <http://localhost:5183>). Use a window about 1440 pixels wide or wider, browser zoom 100%.
4. Do one practice run. Then use **Data → Reset to the demo persona…** and reload.
5. Record the clips one by one if that is easier, and cut waiting time. Do not speed up the app's own responses.

## Shot list and voice-over

| Time | Screen: do this | Say this |
| --- | --- | --- |
| 0:00–0:09 | Start on the loaded graph, **Nothing is lost**, "28 of 28 accounts recoverable". | "If your phone is stolen tonight, which accounts can you still get back? Lockout answers that, entirely in your browser, with Relate." |
| 0:09–0:31 | Click **Phone stolen abroad**. Let the cascade play, then press **Replay cascade**. Point at "19 of 28 accounts locked out". | "Each account has recovery paths. A path needs all its items, and a need can be another account. Take away the phone and what is at home. Relate runs one Cypher query per round until nothing new comes back. Nineteen of twenty-eight are locked." |
| 0:31–0:44 | Click the purple **Lockout cycle: Primary email ⇄ Backup email** label. The graph zooms. In **Why locked**, point at the two missing needs. | "Here is the trap. The primary email recovers through the backup email, and the backup through the primary. Each waits for the other." |
| 0:44–1:01 | Open the **Fixes** tab. Point at **19 → 8**, then at the "76 candidate fixes" footnote. | "The advisor adds one recovery path at a time on a scratch copy, and Relate re-runs seventy-six candidates. Backup codes for the primary email, kept in a second place, take nineteen locked accounts down to eight." |
| 1:01–1:08 | Click **Break-glass sheet**, scroll once, then **Back to the graph**. | "And a printable order to get back in, with no passwords or codes on it." |
| 1:08–1:27 | Click **Inspect Cypher** (it opens on **Saved graph**). Open a statement that starts `MATCH (a:Account)-[:HAS_PATH]->(p:RecoveryPath) WHERE NOT a.id IN $accounts`. Show the query and `elapsed_ms`, then click **Show PROFILE plan**. | "Nothing is hidden. Every statement is here with its time. This is one round of the recovery, and this is its profile plan from Relate." |
| 1:27–1:39 | Close the drawer. **Edit graph** → **Account** → name `Notes app` → **Add** → **Close**. Reload the page. Point at "1 of 29 accounts locked out". | "The graph is saved in the browser's private storage, so my edit survives a reload. The new account has no recovery path yet, and Lockout says so." |
| 1:39–1:50 | Developer tools (F12) → **Network**. Clear the list. Click all three scenarios. The list stays empty. | "And the network panel stays empty. No server, no key, no data leaving this device. That is Lockout." |

The voice-over is about 210 words, a relaxed pace for 1:50.

## Notes for the network shot

- Open the Network panel **after** the page has loaded, or clear it first. Loading the page itself fetches the app's own files.
- Keep the filter on **All** and "Preserve log" off. Do not reload during this shot.
- The Guest window matters here: extensions can add their own requests.

## Check before upload

- [ ] 2:00 or shorter.
- [ ] Shows the stolen-phone cascade, the lockout cycle, a verified fix, the inspect drawer with a PROFILE plan, and the empty Network panel.
- [ ] Shows the graph surviving a reload (the contest asks to see the persistent store).
- [ ] No personal name, email, bookmark, notification or file path visible.
- [ ] Opens in a private window without signing in.
