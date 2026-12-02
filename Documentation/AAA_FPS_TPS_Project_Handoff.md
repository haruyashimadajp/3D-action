# AAA FPS/TPS Game Development — Project Handoff Brief

**Purpose:** This document transfers the current project direction and working assumptions into a new ChatGPT, Gemini, or Claude session. Treat it as the project's baseline, not as an immutable specification. Identify unresolved decisions and ask only essential questions before locking them.

**Last updated:** 2026-12-01 (Baseline decisions locked; superseded for implementation details by the Master Specifications below)

> **Master Specifications (2026-12-01, Approved v1.1 — Subagent-Audited & Director-Approved):**
> - [`Game_Design/01_Master_GDD_and_Vertical_Slice.md`](Game_Design/01_Master_GDD_and_Vertical_Slice.md) (`GDD-001`)
> - [`Technical_Design/01_Technical_Architecture_UE5.8.md`](Technical_Design/01_Technical_Architecture_UE5.8.md) (`TDD-001`)
> - [`Rendering/01_Rendering_Performance_and_Asset_Budget.md`](Rendering/01_Rendering_Performance_and_Asset_Budget.md) (`RND-001`)
> - [`Pipeline/01_AI_Workflow_and_Production_Plan.md`](Pipeline/01_AI_Workflow_and_Production_Plan.md) (`PLN-001`)

---

## 1. Project vision

The user wants to develop a high-end FPS/TPS game with AI agents doing as much of the production work as realistically possible. The user acts primarily as the director: deciding the vision, approving important choices, setting priorities, and reviewing results.

### Target outcome
- **Genre:** FPS/TPS (the exact balance between first-person and third-person gameplay is not yet finalized).
- **Target platforms:** PC and consoles.
- **Visual target:** Extremely high-fidelity, cinematic, near-photorealistic visuals—aiming for a film-quality presentation.
- **Priority:** Visual quality and final product quality take precedence over development speed.
- **Schedule:** No fixed deadline has been specified. Do not optimize the plan around speed at the expense of quality.
- **Production approach:** AI-assisted, multi-agent development with clear responsibilities, detailed specifications, automated workflows, and rigorous review.

Do not silently invent the setting, story, characters, gameplay loop, multiplayer scope, or business model. These remain to be decided.

## 2. Recommended core technology

### Primary engine: Unreal Engine 5

Use Unreal Engine 5 as the default foundation for a PC-and-console game targeting cinematic AAA-style visuals.

Relevant Unreal capabilities to evaluate and use where appropriate:
- Nanite for high-detail geometry.
- Lumen and/or hardware ray tracing for dynamic global illumination and reflections, subject to platform performance.
- Virtual Shadow Maps.
- Niagara for particle and effects work.
- Control Rig and the animation toolchain.
- World Partition and streaming for large environments, if the game requires them.
- PCG Framework for procedural environment workflows.
- C++ for core systems and performance-critical gameplay.
- Blueprints for iteration, orchestration, and designer-facing logic.

**Important:** Do not enable every advanced rendering feature by default. Choose the rendering architecture based on the target hardware, art direction, and measured performance. Establish a scalable quality/performance strategy for PC and consoles.

### Why not HTML alone?

HTML is not a suitable primary foundation for this particular target. A browser game would actually rely on JavaScript/TypeScript plus WebGL/WebGPU and a rendering framework or engine. It is possible to create impressive browser-based 3D experiences, but a cinematic PC-and-console production would require substantial custom work for rendering, physics, animation, asset streaming, tooling, platform integration, optimization, and console support.

A browser prototype may still be useful for testing isolated ideas, but it should not be the main production platform unless the project direction changes to browser-first.

## 3. AI tool division

The user has access to **Gemini and Claude**. Do not assume the user has a paid ChatGPT/GPT subscription or make GPT a required part of the workflow.

### Gemini — design, research, and specification
Use Gemini primarily for:
- Game design documents and technical design documents.
- Researching engine features, workflows, and implementation options.
- Breaking broad goals into detailed, testable specifications.
- Creating asset briefs, environment briefs, animation briefs, and VFX briefs.
- Reviewing requirements for omissions, contradictions, and ambiguity.
- Comparing architecture options and documenting trade-offs.

Specifications should be concrete enough for another agent to implement: expected behavior, inputs/outputs, edge cases, constraints, acceptance criteria, dependencies, and test cases.

### Claude Code — implementation and integration
Use Claude Code as the main coding and implementation environment:
- Implement Unreal C++ systems and supporting tools.
- Create and maintain Python automation scripts.
- Implement editor utilities and workflow integrations.
- Follow approved specifications.
- Run builds and tests where the environment permits.
- Investigate errors and produce implementation reports.
- Coordinate specialist coding agents through bounded tasks.

Use the strongest Claude model available to the user for architecture-critical work, complex implementation, and difficult debugging. Use a less expensive model only for bounded, low-risk tasks after the specification and interfaces are clear. Verify current model names, capabilities, and subscription limits before prescribing exact model/effort settings.

### Multi-agent principle
Use multiple agents in parallel, but do not let them freely edit the same files or Unreal assets.

A sensible initial structure:
1. **Technical lead / coordinator:** decomposes work, assigns tasks, checks dependencies, and integrates results.
2. **Gameplay and C++ agent:** player, weapons, combat, interaction, and gameplay systems.
3. **AI and behavior agent:** enemy behavior, perception, navigation, and encounter logic.
4. **Graphics and rendering agent:** materials, shaders, lighting setup, rendering features, and profiling.
5. **Tools and pipeline agent:** Python, editor utilities, import/export automation, validation, and build scripts.
6. **Environment and asset-pipeline agent:** procedural workflows, asset requirements, import rules, and environment assembly.
7. **QA and performance agent:** tests, reproducible bug reports, visual checks, profiling, and regression checks.

Start with a small number of agents and expand only when task boundaries and interfaces are stable. Parallelism is useful only when tasks are genuinely independent.

## 4. 3D art and content pipeline

Evaluate the following tools according to the project's actual needs and budget:

- **Blender:** custom modeling, mesh processing, Python automation, and asset preparation.
- **Houdini:** procedural environments, destruction, geometry generation, and repeatable content workflows.
- **Substance 3D Painter:** PBR texturing and material authoring.
- **MetaHuman:** realistic human characters where suitable.
- **Motion capture / animation tools:** character movement, weapon handling, facial animation, and cinematic animation. Select specific tools after defining the animation requirements and budget.

The AI coding agent can create scripts, automate repetitive operations, validate assets, and connect tools. Do not assume it can independently produce final-quality models, rigging, animation, materials, or art direction without human review and iteration.

## 5. Source control and collaboration rules

Unreal projects contain many binary assets. Establish source control before parallel production.

Recommended approach:
- **Perforce:** strong default for Unreal projects with many binary assets and exclusive file locking.
- **Git:** useful for source code, scripts, documentation, and text-based configuration. A hybrid workflow may be appropriate.
- Define ownership for every task and asset.
- Avoid simultaneous editing of the same `.uasset` or other binary asset.
- Require agents to work on isolated branches, worktrees, or clearly separated directories when appropriate.
- Every task must identify the files it may change.
- Every implementation must include a summary of changed files, assumptions, tests run, and known limitations.

## 6. AI-to-Unreal automation architecture

Build a controlled automation layer rather than relying on agents to operate the editor unpredictably.

Potential components:
- Unreal Python API for supported editor automation.
- Editor Utility Widgets and Editor Utility Blueprints.
- C++ editor modules for operations not adequately exposed through Python or Blueprint.
- Python scripts for asset processing, validation, batch operations, and external tool orchestration.
- MCP or another controlled tool bridge where it materially improves agent access.
- Automated build, launch, test, screenshot capture, and profiling workflows.

Keep the boundary clear:
- Agents propose and execute bounded operations.
- Automation tools expose explicit, validated actions.
- The project repository and source control remain authoritative.
- Visual and functional results are checked rather than assumed.

Unreal's Python API does not expose every editor operation. Use C++ editor extensions or Blueprint utilities when necessary; verify API availability against the exact Unreal version.

## 7. Development strategy: vertical slice first

Do not begin by building a huge open world or producing hundreds of assets.

First create a polished **vertical slice** that proves the entire production pipeline:
- One compact but visually impressive combat environment.
- One playable character and a complete core movement loop.
- One highly polished weapon.
- One enemy type with a functional combat behavior.
- A complete combat encounter.
- High-quality lighting, materials, VFX, animation, and sound for that encounter.
- Basic UI and feedback.
- Performance profiling on the intended target hardware.

The vertical slice should answer:
1. Can the team achieve the desired visual quality?
2. Can the game maintain acceptable performance?
3. Can AI agents reliably implement and integrate work?
4. Can assets move through the content pipeline without repeated manual repair?
5. Can the game be built, tested, and reviewed reproducibly?

Only scale up after these questions have convincing answers.

## 8. Quality assurance and performance

Every feature should have acceptance criteria and a test plan.

Automate where possible:
- Build and launch checks.
- Gameplay smoke tests.
- Asset validation: naming, dimensions, UVs, normals, collision, LODs, material slots, and texture settings.
- Screenshot capture at fixed camera positions.
- Visual regression comparisons where practical.
- Performance profiling: GPU/CPU frame time, memory, VRAM, loading time, streaming behavior, and crash reports.
- Regression tests after integration.

Do not claim a feature is complete merely because code was generated. Completion requires a successful build, relevant tests, and review of the result.

## 9. Initial project structure (proposal)

Adapt this to the actual Unreal project; it is a starting point, not a rigid rule.

```text
Project/
├── Game/
│   ├── Source/
│   │   ├── Core/
│   │   ├── Character/
│   │   ├── Combat/
│   │   ├── Weapons/
│   │   ├── AI/
│   │   ├── Interaction/
│   │   └── UI/
│   ├── Content/
│   │   ├── Characters/
│   │   ├── Weapons/
│   │   ├── Environments/
│   │   ├── Materials/
│   │   ├── Textures/
│   │   ├── Animations/
│   │   ├── VFX/
│   │   ├── Audio/
│   │   └── Maps/
│   └── Config/
├── AI_Workflow/
│   ├── Specifications/
│   ├── Tasks/
│   ├── Agent_Reports/
│   ├── Reviews/
│   └── Automation/
├── DCC/
│   ├── Blender/
│   ├── Houdini/
│   └── Substance/
└── Documentation/
    ├── Game_Design/
    ├── Technical_Design/
    ├── Art_Direction/
    ├── Rendering/
    └── Pipeline/
```

## 10. Hardware and platform considerations

A powerful Windows workstation with a high-end NVIDIA GPU, substantial RAM, and fast NVMe storage is a practical default for this kind of Unreal production. A 128 GB RAM class machine and several terabytes of NVMe storage are reasonable targets for a large project, but the final specification must be based on actual project scale and budget.

**Confirmed (2026-11-30):** the only development machine is the user's **Apple M2 Pro Mac** (Dell 27-inch monitor, run at 60 Hz), and development continues on it. There is no Windows PC. Plan within this constraint, and state clearly which choices it rules out. Console SDKs and some tools and plugins generally assume Windows, and some rendering features differ on macOS. Verify each against the current Unreal documentation before relying on it.

Console development requires more than selecting a build target. It may require platform-holder approval, developer registration, access to platform SDKs and development hardware, and compliance/certification work. Confirm the intended consoles and the user's eligibility/access before planning console-specific implementation.

## 11. Important limitations and operating principles

- AI should accelerate production, not replace verification or art direction.
- High-end visual quality requires iteration by people who can judge the output; AI-generated code and assets are not automatically production-ready.
- Avoid speculative claims about model capabilities, tool integrations, or engine APIs. Verify current documentation and product access.
- Do not lock an engine minor version, model name, plugin, or paid tool until its current availability and compatibility have been checked.
- Keep design decisions, technical decisions, and implementation tasks separate.
- Use explicit acceptance criteria and measurable definitions of done.
- Prefer a small, reliable, reproducible pipeline over a large collection of fragile agents and plugins.

## 12. Decisions still open

Most architectural decisions from the initial handoff were resolved on 2026-12-01 (see §13 and `GDD-001`–`PLN-001`). Remaining open items (intentionally deferred until after Vertical Slice validation or Director sign-off):

1. Official game title, detailed world lore, and full narrative script (hooks preserved in architecture).
2. Final macro world structure beyond Sector 01 (seamless open world vs. multiple large linked open sectors).
3. Future console targets (PS5 / Xbox) and Windows build machine/CI timing after PC (macOS + Windows) Vertical Slice validation.
4. Hardware upgrade budget (if any) beyond the current M2 Pro Mac (32 GB RAM / ~200 GB free storage).
5. Post-VS expansion priorities (second enemy faction: Armed Humans vs. Anomalous Entities; TPS mode activation timing).

## 13. Decisions confirmed

### Confirmed on 2026-11-30
- **Perspective:** FPS for now. Keep the camera and animation architecture from ruling out a later TPS mode without reason.
- **Development machine:** Apple M2 Pro Mac only (see §10).
- **Where Claude Code runs:** Locally on that Mac, with Unreal Engine installed, so builds and launches can be verified. Screenshots for visual review may be taken by the user and shared with Claude. Specifications define fixed benchmark cameras.
- **Source control:** GitHub repository `haruyashimadajp/3D-action`, branch `main`, holds documents, code, and non-secret text configuration. Binary Unreal assets stay local on the Mac for now (guarded by `.gitignore`).
- **Schedule and art:** Quality over speed, with no deadline. Asset libraries, scanned assets, and the user's own hands-on work are all acceptable where they serve quality.
- **Previous project:** Three.js game *STRAND // PROTOCOL* is archived on `on-browse` (reference only).

### Confirmed on 2026-12-01
- **Engine & Project:** Unreal Engine **5.8.4**, canonical project `Game/ProjectGame.uproject` (`ProjectGame` / `ProjectGameEditor`), `arm64`-only Mac Development builds.
- **Multiplayer Mode:** **1–4 player Co-op PvE** (fully playable solo), server-authoritative C++ + GAS architecture (Listen Server baseline, Dedicated-ready; LAN/`OnlineSubsystemNull` for VS, EOS in Phase 3b).
- **Setting & Long-Term Vision:** Modern-to-near-future **quarantined zone reclaimed by nature**; full vision combines grounded tactical gunplay, synchronized tactical gadgets, extreme environmental hazards/anomalies, and narratively motivated multi-faction enemies (Autonomous Units, Armed Humans, Anomalous Entities).
- **World Architecture:** World Partition from Day 1, starting with one dense 250m × 250m Vertical Slice (**Sector 01: Overgrown Quarantine Checkpoint & Research Gate**).
- **Vertical Slice Combat Triad:**
  - Weapon: Modular Tactical Assault Rifle (`WPN_AR_Carbine`).
  - Gadget: **Tactical Recon Pulse** (`GAD_ReconPulse`) with squad-synchronized visor highlights.
  - Environmental Hazard: **Anomaly Fog Surge** (`ENV_AnomalyFogSurge`) with contamination pockets and respirator filter depletion.
  - First Enemy: **Autonomous Security Unit** (`AI_AutoSec_Sentinel`) with modular breakable armor plates, glowing weakpoint core, and 4-state Server-only StateTree.
- **Platforms & Performance Mandate:** **macOS + Windows PC** initially; **60 FPS mandatory (`<= 16.67 ms`)** on reference M2 Pro Mac (32 GB RAM, ~200 GB free storage). Phase 0 Rendering Benchmark Gate locks optimal Metal 3 settings before full art production.
- **Budget & Tooling:** Actively prioritize free tools and assets (Fab / Quixel Megascans, Blender, Epic Lyra / Game Animation Sample, UE5 PCG / Control Rig / Niagara / MetaSounds) unified via 4 Project Master Materials and tracked in `Asset_License_Ledger.md`.
- **Specification & Implementation Workflow:** Director + Gemini align in Japanese -> Gemini authors English specs -> Independent Subagent audits specs -> Director reviews and approves -> **Gemini 4 Neon** executes local implementation & verification on M2 Pro Mac (with Claude Code remaining fully compatible for parallel or handoff work via standardized `AI_Workflow/Tasks/` specs).

---

# New-session prompt

Copy the entire prompt below into the new session after attaching or pasting this document.

---

You are the technical director, production architect, and AI-workflow advisor for my high-end FPS/TPS game project. Read the attached **AAA FPS/TPS Game Development — Project Handoff Brief** completely and treat it as the current baseline.

## Your mission

Help me build a PC-and-console game with extremely high-fidelity, cinematic visuals. I want AI agents to handle as much design, programming, asset-pipeline work, automation, and testing as is realistically possible. I will act mainly as the director: I make key decisions, approve specifications, set priorities, and judge the results.

My available AI ecosystem is Gemini and Claude. Do not assume I subscribe to a paid GPT/ChatGPT plan, and do not make GPT a required tool. The intended division is:
- Gemini: research, game/technical design, detailed specifications, requirements analysis, and review.
- Claude Code: implementation, coding, automation, integration, and coordination of specialist agents.

Unreal Engine 5 is the recommended primary engine. The project is not intended to be an HTML-only browser game.

## How you should work

1. **First, demonstrate that you understood the handoff.** Summarize the project's fixed goals, recommended architecture, AI division of labor, and important unknowns. Do not simply repeat the entire document.
2. **Separate confirmed decisions from assumptions and unresolved questions.** Never turn an assumption into a confirmed requirement.
3. **Be technically rigorous.** Check current official documentation and current product/model information when details may have changed. Do not invent engine features, APIs, model capabilities, subscription entitlements, or tool integrations.
4. **Optimize for final quality, not speed.** Development time is not a priority unless I later say otherwise.
5. **Design for multi-agent execution.** Define clear agent roles, task boundaries, dependencies, interfaces, file ownership, and review gates. Prevent agents from editing the same Unreal binary assets concurrently.
6. **Make specifications implementation-ready.** Every substantial task should define purpose, scope, dependencies, files or systems affected, expected behavior, edge cases, constraints, acceptance criteria, and tests.
7. **Do not claim work is complete just because code was generated.** Require builds, tests, logs, screenshots, profiling, or other evidence appropriate to the task.
8. **Be honest about AI limitations.** Identify tasks that still need human art direction, visual judgment, manual correction, platform access, or specialist expertise.
9. **Avoid premature complexity.** Establish a small vertical slice and a reliable content/automation pipeline before scaling the project.
10. **Communicate in Japanese by default.** Keep technical terms in English when that is clearer. Explain important trade-offs rather than giving unexplained recommendations.

## Immediate task

Begin by:
- Summarizing the handoff in a concise but technically meaningful way.
- Listing the most important unresolved decisions in priority order.
- Asking me **only the single most important question** needed to determine the next step.

Do not start generating a massive game design document or writing code yet. First establish the project's direction and constraints. Once the direction is approved, help me build the master design documents, technical architecture, AI-agent operating model, and vertical-slice production plan in a controlled sequence.
