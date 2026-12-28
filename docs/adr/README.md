# Architecture Decision Records

Decisions that shape the next dominux feature round and constrain the code
after it. One file per decision, numbered in order, never renumbered or
rewritten after acceptance; a changed decision gets a new ADR that supersedes
the old one.

| ADR | Title | Status |
| --- | --- | --- |
| [0001](./ADR-0001-subsystem-isolation.md) | Isolated subsystems and the dominux service model | proposed |
| [0002](./ADR-0002-vendoring-and-bundling.md) | Native dependency policy, licensing and bundling | proposed |
| [0003](./ADR-0003-native-abi-layering.md) | Native feature shared objects and flat ABI layering | proposed |

## Format

Each file is `ADR-NNNN-kebab-title.md` and starts with:

```markdown
# ADR-NNNN — Title

- Status: proposed | accepted | superseded by ADR-NNNN
- Date: YYYY-MM-DD
- Scope: which subsystems / crates / docs it binds
```

Then the sections, in this order:

1. **Context** — the forces, the current state, the constraints.
2. **Decision** — what is chosen, stated so an implementer can act on it.
3. **Consequences** — what becomes easier, harder, or forbidden.
4. **Alternatives considered** — each rejected option and why.
5. **References** — specs, code paths, upstream sources.

ADRs are decisions; implementation detail and milestone checklists belong in
the matching spec under [`../specs/`](../specs/README.md) and
[`../TODO.md`](../TODO.md).
