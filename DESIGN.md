---
version: alpha
name: Faro
description: Quiet, neutral chrome for Paseo. Content first, one accent, nothing that moves on its own.
colors:
  dark:
    background: "#0E0E10"
    sidebar: "#0A0A0B"
    sidebarHover: "#161618"
    sidebarSelected: "#1D1D20"
    raised: "#141416"
    control: "#1A1A1D"
    surface3: "#1F1F23"
    surface4: "#2A2A2F"
    border: "#26262B"
    foreground: "#ECECEE"
    mutedForeground: "#A3A3AB"
    foregroundExtraMuted: "#8A8A93"
    accent: "#ECECEE"
    ring: "#6E6E78"
  light:
    background: "#FCFCFC"
    sidebar: "#F5F5F6"
    sidebarHover: "#EDEDEF"
    sidebarSelected: "#E6E6E9"
    raised: "#FFFFFF"
    control: "#F1F1F3"
    surface3: "#EEEEF0"
    surface4: "#E2E2E6"
    border: "#E4E4E8"
    foreground: "#141416"
    mutedForeground: "#52525B"
    foregroundExtraMuted: "#64646D"
    accent: "#141416"
    ring: "#8A8A93"
  midnight:
    background: "#050913"
    sidebar: "#02050C"
    sidebarHover: "#0C1322"
    sidebarSelected: "#132037"
    raised: "#0A1222"
    control: "#0F192E"
    surface3: "#16233D"
    surface4: "#1F2E4C"
    border: "#1B2945"
    foreground: "#F1F5FD"
    mutedForeground: "#A0AECC"
    foregroundExtraMuted: "#7F8DAE"
    accent: "#3F7DFF"
    ring: "#3F7DFF"
typography:
  family: Paseo's system font (plugins cannot load fonts)
  sizes: { tiny: 11, small: 12, base: 13, h: 15, title: 24, big: 28 }
  weights: ["400", "500", "600"]
  numbers: tabular
rounded: { control: 6, row: 8, card: 12, pill: 999 }
spacing: { unit: 4, row: 8, card: 16, section: 24 }
motion:
  default: none
  allowed: hover and pressed tints only, applied instantly
components:
  row: { height: 28, radius: 8, hover: "foreground 5%", selected: "accent 12%" }
  segmented: { track: "foreground 6%", item: 26, selected: "foreground 12%" }
  card: { surface: raised, border: hairline, radius: 12 }
---

# Faro design

## Overview

Faro sits inside Paseo next to the chat, so it borrows the chat's calm. The reference points are Claude Code, Antigravity and Capy: neutral surfaces, plain text and quiet controls. When the user is reading the transcript, Faro should step back.

## Colors

- Faro Dark (Graphite) and Faro Light (Porcelain) are neutral greys. Their accent is the foreground color, so selection and primary buttons read as ink rather than as a brand color. Inline code and selected rows stay grey.
- Faro Midnight keeps one blue accent for people who want color.
- Status colors (quota bars, failures) are the only other hues, and they mean something: green is fine, amber is low, red is out.
- All text meets 4.5:1 on its surface. The focus ring meets 3:1.
- Paseo only takes 14 color tokens from a plugin. Everything else (inline code, accent foreground) Paseo derives from them, so check those after any palette change.

## Typography

- One family: Paseo's own. Plugins cannot ship fonts.
- Most UI uses three sizes: 12, 13 and 15. 24 and 28 are only for the Home greeting and big numbers.
- Labels use sentence case. No uppercase with letter spacing.
- Numbers that change (tokens, quota, times) use tabular figures.

## Layout

- Lists are rows, not cards. A card only groups a whole section (the main agent, Plans, Now).
- No card inside a card.
- Sections are separated by space or a hairline, never by a filled band.
- Hover actions sit in a fixed-width slot so rows never shift when the pointer enters.

## Elevation and depth

Flat. Depth comes from the surface ladder (background, raised, control, surface3, surface4) and hairline borders. No shadows, blur or gradients.

## Shapes

Radius 6 for small controls, 8 for rows and buttons, 12 for cards and popovers. Pills only for avatars and progress tracks.

## Motion

None by default. Hover and pressed tints change instantly. Nothing loops or pulses, so `prefers-reduced-motion` needs no special case.

## Voice and content

- Direct and short. Say what happened or what to do.
- No em dashes, no exclamation marks, no filler such as "Let's".
- Spanish strings live in `client/i18n.ts` and follow the same rules.

## Components

- **Row**: 28 px high, radius 8. Hover is a 5% foreground tint; selected is a 12% accent tint.
- **Segmented control**: replaces groups of bordered buttons (thinking level, 24 h / 14 d). The track is 6% foreground and the selected item is 12% foreground with weight 600.
- **Model picker**: search, Auto, Recent (only with more than six models), then one group per provider with sentence-case headers. The thinking bar stays at the bottom and follows the focused model.
- **Card**: raised surface, hairline border, radius 12, padding 16.
- **Chat**: Faro doesn't restyle messages. The recommended pairing is the Chat Skins plugin set to "Claude Code", which keeps tool calls as quiet one-line rows.

## Do's and don'ts

- Do keep one accent per theme.
- Do use hairlines and spacing to separate.
- Do use segmented controls for one choice among a few.
- Don't add decorative chips, badges or icons next to every label.
- Don't use beige with terracotta, or slate with neon purple.
- Don't animate anything that isn't a direct response to the pointer.
- Don't use uppercase tracked labels or more than three text sizes in one view.
