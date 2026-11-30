# Project memory

## Product intent & audience

- Outfit/wardrobe management app where users can view and save outfits ("looks").
- App stores outfits in Supabase; seeded with default outfits when database is empty.

## Brand personality & voice

- User communicates in Malay (Bahasa Malaysia); responses should match.

## Visual design & UX direction

- Framework: Vite + React.
- UI presents stored records as "outfits" while the underlying Supabase table is named `looks`.

## Decisions, constraints & rationale

- Backend: Supabase; table `looks` is the source of truth for saved outfits.
- The `looks` table does **not** have a `code` column; saving must match the actual DB schema.
- Save operations must surface errors explicitly instead of swallowing them silently (previous silent failure caused data to appear empty after refresh).
- Default outfits are seeded into Supabase only once when the table is empty; existing items are never overwritten or deleted.
- Unused/legacy variables in the save path were removed to keep the codebase clean.

## Open questions & assumptions

- Exact column structure of `looks` beyond absence of `code` is not fully documented; assumed to match whatever the corrected save path now targets.
- Auth/multi-user behavior is unknown; current behavior assumes a single shared table.