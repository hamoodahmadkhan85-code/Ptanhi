# Project memory

## Product intent & audience

- Multiplayer Ludo dice/board game, built with Vite + React.
- Modes: Play with Friends (6-digit room code), Play Online (auto-matchmaking), Play with Computer, Pass and Play.
- Players expect low-latency real-time sync across devices (turns, dice rolls, token moves, lobby roster, start flow) via Firebase Realtime Database.
- Email is fully removed from the product: no email prompts in entry, settings, or any flow.

## Brand personality & voice

- Playful, competitive, mobile-first game UI; friendly and casual tone.

## Visual design & UX direction

- Existing board visuals, layout, colors, sounds, and Ludo rules are frozen — never alter them when adding features.
- Styling: Tailwind CSS with a theme system including dark-mode variants; new components must match the existing theme and gain dark-mode styles.
- Icons/logos via lucide-react (per `.bolt/prompt`); no extra UI/icon packages without explicit request.
- Avatars (Friends/Online only, near dice box before player name): rendered as clean squares — small border-radius (~6px), `overflow: hidden`, `object-fit: cover`, no background silhouette peeking. "Play with Computer" and "Pass and Play" keep original icons — no avatars.
- Mandatory startup profile gate: first launch opens a setup screen (no home access), no pre-filled name/gender/avatar. Requires (1) non-empty name, (2) explicit gender (Male/Female), (3) explicit avatar choice — gender-matching presets, gallery image (canvas-compressed), or web URL. "Enter Game" disabled until all three; profile persists so gate doesn't reappear.
- Cheat menu ("MatrixPanel"): "Apply to Opponents" lists every active opponent except `myPlayerId` with name, color dot, and tap-to-toggle selection boxes — no auto-selection; supports one/some/all with highlight fill. UI kept as-is.
- Lobby slots: rendered from live Firebase `players` object on every connected screen (host included); start button shows "Host will start the game" until 2+ players.

## Decisions, constraints & rationale

- Data model: `rooms/{roomCode}` (players keyed by `playerId` with `id, name, color, gender, avatar, online: true`; `hostId`; `status`; `countdownEndsAt`; authoritative `turn` = active playerId; dice state `diceValue`/`isRolling`/`lastRolledBy`); `onlineQueue` for matchmaking; `rooms/{roomCode}/cheatTargets/{targetPlayerId}` for per-player cheat rules. Email not stored anywhere.
- Cheat sync (current shape): all controls — "Apply to Me", "Apply to Opponents", "Unlimited Six", digit buttons 1–6 — write `{ unlimitedSix: boolean, forcedNumber: number | null, updatedAt: Date.now() }` via atomic `update()` to `cheatTargets/{targetPlayerId}` (self, or one update per selected opponent). Live `onValue()` listener on `cheatTargets` on every device in both Friends and Online modes.
- Roll resolution: rolling device checks `cheatTargets/{rollingPlayerId}` before randomizing — `unlimitedSix: true` forces 6 every roll until disabled; `forcedNumber` 1–6 forces that number once (displayed on all screens, never stuck on "ROLL"), then cleared in Firebase so subsequent rolls are random. No cheat entry → random 1–6.
- Dice display: result (incl. cheat override) written as dice state; all devices render numeric value; "ROLL" placeholder only pre-first-roll.
- Turn sync: single authoritative `turn` field via `onValue` on all phones; controls locked to `turn === myPlayerId`; turn advanced by one write on completion.
- Profile gate items stored in `localStorage` and synced to `rooms/{roomCode}/players/{playerId}` when joining/creating Friends or Online rooms.
- Avatar source model: gender-based presets, gallery selection (canvas compression via shared helper), or web image URL. Play Online reads each player's avatar from their room entry on all screens.
- Lobby sync: Friends create/join and Online both set up a room `onValue` watcher from the start; player count derives from live `players` object (filtering `online !== false`).
- Host start: enabled when `myPlayerId === room.hostId` and `playerCount >= 2`; writes `status: "playing"`. Play Online "Start Now" pressable by any player once 2+ gathered (not host-gated).
- Play Online merging: no room codes — writes to `onlineQueue`, players merged into one room at 2–4 via `onValue` + transactions; 20s countdown stored as shared `countdownEndsAt`, auto-starts at 0 with 2+ players; solo player's timer resets.
- Color assignment join-order based: blue, red, green, yellow.
- Code conventions: `@/` path alias; hooks-based React; Firebase is source of truth in networked modes.
- Stability discipline: type check + production build run as verification after changes (both pass after latest cheat/forcedNumber/updatedAt alignment).

## Open questions & assumptions

- Room code generation/collision handling and queue cleanup on disconnect assumed handled by existing transaction logic; mid-game disconnect/rejoin edge cases unspecified.
- Assumed 4-player max per room; queue overflow behavior undefined.
- Whether cheat-menu controls should be host-restricted is unspecified — currently any player can set cheats.
- Avatar persistence for web photos (URL vs upload) not yet confirmed.
- Solo-player countdown reset vs. only-start-on-2 behavior may need tuning.
- Gate doesn't handle profile editing after entry; partial-profile corruption edge case in localStorage unaddressed.
- `unlimitedSix` must be manually toggled off (no auto-expiry); confirm that's desired long-term.