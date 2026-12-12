---
name: DockLite
description: Operator interface for local and remote Docker engines
colors:
  background: "#090f15"
  card: "#10161e"
  foreground: "#e3eaed"
  primary: "#1277f3"
  link: "#69aeff"
  control-fill: "#378ffb"
  control-hover: "#55a0fc"
  muted: "#1a2028"
  ink-soft: "#a5b6c8"
  input: "#58697e"
  border: "#252d37"
  ring: "#74b5fb"
  success: "#21c45d"
  warning: "#f59f0a"
  danger-ink: "#ff8989"
  danger-fill: "#be2d37"
typography:
  heading:
    fontFamily: "JetBrains Mono, monospace"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.3
  body:
    fontFamily: "Inter, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  data:
    fontFamily: "JetBrains Mono, monospace"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  sm: "2px"
  md: "4px"
  lg: "6px"
spacing:
  compact: "8px"
  row: "12px"
  panel: "16px"
  page: "24px"
components:
  button-primary:
    backgroundColor: "{colors.control-fill}"
    textColor: "{colors.background}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  button-outline:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  button-destructive:
    backgroundColor: "{colors.danger-fill}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  filter:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    padding: "8px 12px"
  active-navigation:
    backgroundColor: "{colors.muted}"
    textColor: "{colors.link}"
    rounded: "{rounded.md}"
    padding: "8px 12px"
  running-status:
    textColor: "{colors.success}"
    rounded: "{rounded.sm}"
    padding: "2px 10px"
  stack:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "12px 8px"
---

# DockLite

## Overview

DockLite is a compact Docker console for operators. The first questions are which engine is active, what is running and which resources an action will affect. Keep those answers visible during filtering, selection and navigation.

The Compose tree is the signature. Its branches express actual project membership. Keep the surrounding surfaces flat and quiet so names, live readings and actions are easy to scan.

## Colors

Use the navy canvas and card colors in [src/index.css](src/index.css). Brand blue marks project structure. Lighter blue carries links and active navigation. Filled primary controls use dark text. Green indicates running, healthy or Start. Red identifies Stop, removal and errors. Amber signals a pause or degraded state. Pair colors with a shape, label or both.

## Typography

Use JetBrains Mono for headings, names, IDs, measurements, logs and commands. Use Inter for instructions, form labels and most controls. Headings step down to 1.25rem in compact workspaces. Keep numbers tabular. Reserve small uppercase labels for table headers and measurement names.

## Layout

The sidebar becomes a drawer below 1024px. Keep the engine name in the mobile header. Inventory responds to the width left after navigation. As space narrows, move secondary controls into More and show status beneath the name. Keep selection, primary actions and status reachable. Check long registry names, increased text size and landscape views.

## Elevation & Depth

Use subtle borders and a single change of surface for grouped content. Reserve shadows for overlapping tools such as the log panel. Keep confirmation dialogs focused on their targets and consequences.

## Shapes

Use 4px corners on buttons, inputs and navigation rows and 6px on inventory frames. Small status dots and hollow branch endpoints stay circular. The feather mark keeps its original shape.

## Components

- **Navigation** uses a muted fill and blue icon and label for the current route. Keyboard focus has a separate visible outline.
- **Compose** starts the trunk at the expanded chevron. Connect each child to a hollow node and end at the final member. The row toggles expansion. Selection and actions work independently.
- **Container rows** open monitoring from the row background or activity icon. The name leads to details. A green triangle starts a container and a red square stops it. Keep the trash icon separate and confirmation explicit.
- **Mobile actions** use the desktop icons with text labels. Keep removal last and visually separated. Disabled actions explain the requirement.
- **Feedback** keeps errors near their controls. Preserve drafts, identify stale data and provide recovery. Respect reduced motion. Animate meaningful changes such as expanding a group or updating a memory gauge.

## Do's and Don'ts

- Do use the existing DockLite SVG in sign-in and navigation.
- Do preserve the green Play and red Stop pair on rows, stacks and bulk controls.
- Do verify Dashboard and Containers together with real interactions at phone and desktop sizes.
- Don't add a colored stripe, inset shadow or glow to the selected sidebar link.
- Don't infer a Compose action from similar names.
- Don't use decorative gradients, floating tiles or entry animations across every row.

Use [the responsive workflow tests](tests/e2e/responsive.spec.ts) and compare rendered controls with this guide after changes. Update the token snapshot and [Impeccable previews](.impeccable/design.json) alongside intentional changes to the interface.
