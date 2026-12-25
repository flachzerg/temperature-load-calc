# Specification: Modern Visual Workbench UI/UX

## Requirement: Registered Modern Components Only
All workbench and domain UI controls MUST be built on registered modern components in `frontend/src/components/ui/` (shadcn/ui + installed `radix-ui` primitives) and `lucide-react` icons. Native `<select>`, native `<input type="checkbox">`, and hand-rolled dropdown/dialog/tooltip primitives MUST NOT appear in rendered workflow views.

## Requirement: Visual-First, Icon-Over-Text, Zero AI Kickers
UI views MUST express status, provenance, compression, air-gap topology, and actions via icons, tooltips, and proportional SVG engineering schematics rather than verbose text badges or AI kicker copy.

### Scenario: Live visual feedback for wall layer compression
- GIVEN a user editing a segment wall stack in `StackEditor`
- WHEN the user toggles an air gap or lowers clearance `H` below nominal insulation thickness
- THEN `StackSection` SHALL immediately render a proportional SVG cross-section showing nominal vs compressed insulation thickness and air-gap channels without redundant prose labels.
