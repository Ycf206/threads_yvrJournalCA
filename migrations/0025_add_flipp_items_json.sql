-- Migration 0025: Cache structured Flipp flyer product items for interactive checkbox selection in FlyerEditorModal
ALTER TABLE flipp_flyers ADD COLUMN items_json TEXT;
