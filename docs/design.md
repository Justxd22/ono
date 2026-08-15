# Design specification

ONO should feel like a dark network observatory: technically serious, slightly strange,
and alive with block activity. Pixel details provide identity; spacing, typography, and
motion remain polished rather than nostalgic or noisy.

The document shell is localization-aware. English is the fallback and Arabic is the first RTL
proof language. Locale choice is stored with other browser preferences; `<html lang>` and `dir`
change together. Layout CSS uses logical inline properties, while hashes, amounts, ranks, and
other protocol evidence are isolated left-to-right so direction changes cannot reorder bytes.

## Brand

- Name: **ONO**
- Expansion: **Onion Network Observatory**
- Tagline: **The burn is the signal.**
- Logo: a pixel-built onion whose contour expands into signal rings. The primary generated mark
  uses violet and lavender on transparency, remains recognizable at favicon size, and is stored as
  project-owned PNG assets. UI effects such as glow stay in CSS rather than the source image.
- Voice: precise with heat. Prefer “observed,” “verified,” “burned,” and “unavailable.”
  Never use “trusted,” “legitimate,” “approved,” or “safe” as consequences of rank.

## Color tokens

| Token   | Value     | Use                        |
| ------- | --------- | -------------------------- |
| canvas  | `#080811` | page background            |
| surface | `#0E0E19` | panels                     |
| raised  | `#171523` | overlays/selected rows     |
| line    | `#302D3E` | borders and dividers       |
| text    | `#F7F5FB` | primary text               |
| muted   | `#AAA6B7` | secondary text             |
| ember   | `#FF8708` | burn and rank              |
| violet  | `#B869FF` | onion identity             |
| cyan    | `#50D9FF` | network and scanning       |
| acid    | `#82EC3E` | cryptographically verified |
| crimson | `#FF4D6D` | warning and error          |

Any view uses at most three accents. State always has an icon/text label in addition to
color or glow. Body text and controls MUST meet WCAG 2.2 AA contrast; muted color is not
used below the tested size/weight threshold.

## Typography

- Jersey 10: self-hosted display face for wordmark, headings, ranks, timers, tabs, badges,
  and buttons. Do not use it for paragraphs or dense form help.
- Inter: self-hosted body and form face.
- IBM Plex Mono: self-hosted for hashes, sats, heights, and record bytes.
- Use tabular figures for volatile numeric fields. Hashes wrap at byte groups and retain a
  copy action with full accessible label.

## Shape, space, and layers

Use a 4 px base grid, chamfered pixel corners, and crisp 1 px borders. Primary panels use
16–24 px internal spacing; dense proof tables may use 8–12 px. A subtle block lattice sits
on the canvas and never reduces readability. Shadows are shallow; glow indicates active
network state, not general decoration.

## Observatory layout

Desktop has a compact top bar (brand, network, source/quorum, privacy) followed by scope
tabs, an epoch/scan rail, top-three showcase, and ranked table. Mobile keeps the same
information order, turns rows into proof cards, and uses sticky scope controls.

Each rank row includes rank, local identicon/icon, title or onion shorthand, exact sats,
confirmation label, creative availability, delegation observation, and proof expansion.
Top-three cards may enlarge rank and burn but retain the same caveat language.

Empty states distinguish Waiting for slot, Scanning, No records, Offline cache, and Quorum
lost. A frozen board visibly shows the last verified height/time.

## Advertiser studio layout

Use a vertical step rail on desktop and compact progress header on mobile. The persistent
cost tray shows exact burn, estimated fees, eligible heights, and refund state. Destructive
financial confirmation is a dedicated review screen, never a small modal. Raw transaction
details are collapsible but always available before signing.

## Motion

- Sync pulses advance only when verified scan work advances; no fake perpetual progress.
- Rank changes use brief position transitions; reorg removals use a clear withdrawal state.
- Ambient lattice movement is low amplitude and pauses offscreen/backgrounded.
- `prefers-reduced-motion` disables ambient motion and replaces transforms with instant
  state changes or short opacity changes. No essential meaning depends on animation.
- Prefer CSS and a bounded canvas layer; avoid WebGL in v1.

## Content and privacy states

Ask once: “Load verified ad artwork from content stores?” Visual mode fetches hash-verified
creative; Privacy mode uses a local identicon and fetches only on explicit reveal. Tor
Browser defaults to Privacy. The choice is reversible in the header. Onion verification is
always a separate explicit action and shows that it creates a Tor request to that service.

## Accessibility and resilience

- Full keyboard order, visible focus, skip links, landmark structure, and no hover-only UI.
- Live regions announce scan completion/quorum changes without narrating every block.
- Tables have a card alternative on narrow screens; dialogs trap and restore focus.
- Plain-text creative is clamped with an explicit expand control; Unicode bidi controls are
  surfaced/neutralized according to the security document.
- Minimum touch target 44×44 CSS px. Zoom to 200% without lost actions.
- First-class testing in Tor Browser/Firefox ESR and current Chromium.

## Required component states

Storybook stories and screenshot tests cover every component in loading, empty, success,
provisional, final, unavailable, stale, warning, error, privacy, and reduced-motion states.
The initial visual baseline uses deterministic fake identities and contains no real onion
service or mainnet advertiser data.
