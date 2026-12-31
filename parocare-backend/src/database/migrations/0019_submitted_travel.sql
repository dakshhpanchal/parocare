-- The drives a pay period was submitted with, as minutes by visit id. A submitted period cannot
-- change until it is reopened, so later changes to areas or drive times must not change its pay.
-- Null for periods an older version of the API submitted; 0020 deals with those.
ALTER TABLE timesheet_periods ADD COLUMN travel_by_visit jsonb;
