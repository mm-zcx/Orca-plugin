// packages/flowdeck/tests/fixtures/host-tokens.mjs
//
// Single source of truth for Orca host `--orca-*` CSS variables measured from
// Orca 1.4.318 (`plugin-panel-design-tokens` / `client.css`), eliminating
// Harness-Host Token Drift (FD-SC7, spec docs/specs/flowdeck-ux-flow-and-ui-fit.md §4.1 & §7.1).
//
// Consumed by:
//   - packages/flowdeck/tests/verify-panel.mjs (Headless Chrome verification harness)
//   - packages/flowdeck/scripts/lib/gates.mjs (WCAG 2.1 contrast & single-source token gates)
//   - Future Slice 5 side-by-side acceptance matrix harnesses

export const ORCA_HOST_TOKENS_VERSION = '1.4.318'

export const ORCA_HOST_TOKEN_NAMES = Object.freeze([
  '--orca-background',
  '--orca-foreground',
  '--orca-card',
  '--orca-card-foreground',
  '--orca-popover',
  '--orca-popover-foreground',
  '--orca-primary',
  '--orca-primary-foreground',
  '--orca-secondary',
  '--orca-secondary-foreground',
  '--orca-muted',
  '--orca-muted-foreground',
  '--orca-accent',
  '--orca-accent-foreground',
  '--orca-destructive',
  '--orca-destructive-foreground',
  '--orca-border',
  '--orca-input',
  '--orca-ring',
  '--orca-radius',
  '--orca-font-sans',
  '--orca-font-mono',
])

export const ORCA_HOST_TOKENS = Object.freeze({
  light: Object.freeze({
    '--orca-background': '#ffffff',
    '--orca-foreground': '#0a0a0a',
    '--orca-card': '#ffffff',
    '--orca-card-foreground': '#0a0a0a',
    '--orca-popover': '#ffffff',
    '--orca-popover-foreground': '#0a0a0a',
    '--orca-primary': '#171717',
    '--orca-primary-foreground': '#fafafa',
    '--orca-secondary': '#f5f5f5',
    '--orca-secondary-foreground': '#171717',
    '--orca-muted': '#f5f5f5',
    '--orca-muted-foreground': '#696969',
    '--orca-accent': '#f5f5f5',
    '--orca-accent-foreground': '#171717',
    '--orca-destructive': '#e40014',
    '--orca-destructive-foreground': '#450a0a',
    '--orca-border': '#e5e5e5',
    '--orca-input': '#e5e5e5',
    '--orca-ring': '#a1a1a1',
    '--orca-radius': '0.625rem',
    '--orca-font-sans': '"Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    '--orca-font-mono': '"SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  }),
  dark: Object.freeze({
    '--orca-background': '#0a0a0a',
    '--orca-foreground': '#f0f0f0',
    '--orca-card': '#171717',
    '--orca-card-foreground': '#f0f0f0',
    '--orca-popover': '#171717',
    '--orca-popover-foreground': '#f0f0f0',
    '--orca-primary': '#e5e5e5',
    '--orca-primary-foreground': '#171717',
    '--orca-secondary': '#262626',
    '--orca-secondary-foreground': '#f0f0f0',
    '--orca-muted': '#262626',
    '--orca-muted-foreground': '#acacac',
    '--orca-accent': '#404040',
    '--orca-accent-foreground': '#f0f0f0',
    '--orca-destructive': '#ff6568',
    '--orca-destructive-foreground': '#ffffff',
    '--orca-border': '#ffffff12',
    '--orca-input': '#ffffff26',
    '--orca-ring': '#737373',
    '--orca-radius': '0.625rem',
    '--orca-font-sans': '"Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    '--orca-font-mono': '"SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  }),
})

function formatTokenBlock(theme, indent = '      ') {
  const tokens = ORCA_HOST_TOKENS[theme]
  return ORCA_HOST_TOKEN_NAMES
    .map((name) => `${indent}${name}: ${tokens[name]};`)
    .join('\n')
}

/**
 * Renders the light + dark `:root` CSS declarations for verification harnesses
 * directly from the measured Orca 1.4.318 host tokens fixture.
 */
export function renderHostTokensCss() {
  return [
    `    /* Orca ${ORCA_HOST_TOKENS_VERSION} measured host tokens (single source: host-tokens.mjs) */`,
    '    :root, :root[data-theme="light"] {',
    '      color-scheme: light;',
    formatTokenBlock('light'),
    '    }',
    '    :root[data-theme="dark"], :root.dark {',
    '      color-scheme: dark;',
    formatTokenBlock('dark'),
    '    }',
  ].join('\n')
}
