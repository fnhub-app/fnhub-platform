-- Custom positions (e.g. "Director of Housing").
-- A staff member keeps their BASE role in staff.role (that is what row-level
-- security and every capability check read). The optional staff.position
-- holds a nation-defined position key ("pos_<slug>") from
-- housing_settings.custom_positions, which changes the person's title and
-- their approvals only. NULL = no custom position (plain base role).
alter table staff add column if not exists position text;

comment on column staff.position is
  'Optional custom position key (pos_*) from housing_settings.custom_positions; staff.role stays the base role.';
