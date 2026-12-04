# Faro architecture

Where Faro's code runs and the few decisions that shape it. The file layout is the repository itself; hooks, RPCs and settings are indexed in the [Reference](REFERENCE.md).

Paseo runs plugin code in two places: the **client** bundle inside every app (desktop, web, iOS, Android) and the **server** bundle in a daemon subprocess. `shared/` holds contracts and pure functions both use.

```mermaid
flowchart LR
    subgraph App["Paseo app (each device)"]
        C["client/main.tsx<br/>screens, sidebar view, panels,<br/>composer items, timeline cards, themes"]
    end
    subgraph Daemon["Paseo daemon"]
        S["server/main.ts<br/>hooks, RPCs, agent tools,<br/>notifications, timers"]
        AG["Agents: Claude Code, Codex, OpenCode"]
    end
    SH["shared/<br/>contracts, router, recap, levels, council"]
    C -- "RPC (faro.*)" --> S
    S -- "hooks" --- AG
    AG -- "faro_* tools over MCP" --> S
    C -.-> SH
    S -.-> SH
```

## Rules the tests hold

These used to be prose here; now a test fails when one breaks.

- No import cycles, a tiny `server/main.ts`, every file in `server/plugin`, `server/rpc` and `server/hooks` under 450 lines, and the full RPC and hook surface still registered: `tests/architecture.test.mjs`.
- `shared/` imports no Node built-ins, `server/` or `client/`; `client/` imports no Node built-ins or `server/`; static prompts never read the clock; intervals are unref'd; no hardcoded home paths; analyzer queries set `staleTime`; agent tool inputs are bounded; doc links resolve; the always-on prompts stay under their token ceilings: `tests/arch-lint.test.mjs`.
- The committed bundles match the source: `tests/bundle.test.mjs`.

## Decisions

- **One package.** Paseo loads a plugin from one folder with one app entry and one daemon entry. `shared/` is already the common layer, so a monorepo would add a build per package and nothing for users.
- **Prebuilt bundles.** Paseo builds a plugin from its folder on every daemon start or reload and checks every import of every file: with Faro's ~600 files that took 27 s on Windows. So `index.client.tsx` and `index.server.ts` only re-export two committed bundles, built with Paseo's own esbuild settings.
- **Timers borrow a connection.** Paseo gives a plugin its API only inside a hook or an RPC, so the timers use the API from the latest one. After a daemon restart with nothing reaching Faro, `server/boot-link.ts` opens a local connection the way the `paseo` CLI does, until the first hook brings the plugin's own ([Running it 24/7](OPERATIONS.md#running-it-247)). Features that draw cards in a chat never use it: Paseo lets only a plugin's own session append timeline items.
- **Phones are first-class.** React Native primitives only, every colour from the theme, and DOM code only in `client/web.ts` behind `Platform.OS === "web"`.

```mermaid
flowchart LR
    SRC["client/main.tsx, server/main.ts<br/>and everything they import"]:::you --> B["npm run build<br/>(esbuild, Paseo's settings)"]:::faro
    B --> CB["client/faro.bundle.js<br/>server/faro.bundle.js<br/>(committed)"]:::faro
    CB --> IX["index.client.tsx, index.server.ts<br/>re-export them"]:::faro
    IX --> P["Paseo builds the plugin<br/>~1 s, a few imports to check"]:::agent
    T["tests/bundle.test.mjs"]:::quiet -. fails when a bundle is out of date .-> CB
    classDef you fill:#fde68a,stroke:#b45309,color:#111
    classDef agent fill:#bbf7d0,stroke:#15803d,color:#111
    classDef faro fill:#bfdbfe,stroke:#1d4ed8,color:#111
    classDef quiet fill:#e5e7eb,stroke:#6b7280,color:#111
```
