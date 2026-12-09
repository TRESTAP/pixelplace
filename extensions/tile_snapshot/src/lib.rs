//! `tenant:tile_snapshot` (Pixel Place): writes each placed pixel into the
//! tile object its subject names. The answer is a patch setting `tile`, one
//! key of `pixels` (palette index) and the same key of `authors` (who placed
//! it, "" for no name); the host merges map keys and creates the tile on its
//! first pixel (platform card 535c9aff), so nothing needs to be read. A pixel
//! whose subject is not its tile's ID, without a colour or from the load test
//! (author `bot-*`) is acknowledged without a change.

use pixelplace_common::{cell, palette_index, tile_id};
use serde_json::{Map, Value, json};
use trestap::ext::{self, ExtError, Request, Response};

/// What one pixel changes in its tile.
#[derive(Debug, PartialEq)]
pub struct Update {
    pub tile: String,
    pub pixels: Map<String, Value>,
    pub authors: Map<String, Value>,
}

/// The tile update for one pixel, or `None` for no change.
pub fn update(payload: &Value, subject: Option<&str>) -> Option<Update> {
    let author = payload.get("author").and_then(Value::as_str).unwrap_or("");
    if author.starts_with("bot-") {
        return None;
    }
    let x = u32::try_from(payload.get("x")?.as_u64()?).ok()?;
    let y = u32::try_from(payload.get("y")?.as_u64()?).ok()?;
    let c = cell(x, y)?;
    if subject? != tile_id(&c.tile).to_string() {
        return None;
    }
    let colour = palette_index(payload.get("color")?.as_str()?)?;
    let key = c.index.to_string();
    let mut pixels = Map::new();
    pixels.insert(key.clone(), json!(colour));
    let mut authors = Map::new();
    authors.insert(key, json!(author));
    Some(Update { tile: c.tile, pixels, authors })
}

/// The `processor` function.
pub fn snapshot(req: Request) -> Result<Response, ExtError> {
    let event = req.require_event()?;
    let Some(u) = update(&event.payload_json()?, event.subject()) else {
        return Ok(Response::ack());
    };
    let patch = ext::patch("tenant:pixel_tile")
        .set("tile", u.tile)
        .set("pixels", Value::Object(u.pixels))
        .set("authors", Value::Object(u.authors))
        .build()?;
    Ok(Response::ack().patch(patch))
}

trestap::extension!(processor = snapshot);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pixel_becomes_one_key_of_its_tile_with_its_author() {
        let id = tile_id("t-1-0").to_string();
        let u = update(&json!({"x": 129, "y": 1, "color": "#e50000", "author": "ada"}), Some(&id)).unwrap();
        assert_eq!(u.tile, "t-1-0");
        assert_eq!(Value::Object(u.pixels), json!({"129": 5}));
        assert_eq!(Value::Object(u.authors), json!({"129": "ada"}));
    }

    #[test]
    fn new_colours_and_no_name() {
        let id = tile_id("t-0-0").to_string();
        let u = update(&json!({"x": 2, "y": 0, "color": "#000000"}), Some(&id)).unwrap();
        assert_eq!(Value::Object(u.pixels), json!({"2": 16}));
        assert_eq!(Value::Object(u.authors), json!({"2": ""}), "a stale name never survives");
    }

    #[test]
    fn bots_wrong_subjects_and_odd_pixels_change_nothing() {
        let id = tile_id("t-0-0").to_string();
        assert_eq!(update(&json!({"x": 1, "y": 1, "color": "#e50000", "author": "bot-7"}), Some(&id)), None);
        assert_eq!(update(&json!({"x": 200, "y": 1, "color": "#e50000"}), Some(&id)), None);
        assert_eq!(update(&json!({"x": 1, "y": 1, "color": "#e50000"}), None), None);
        assert_eq!(update(&json!({"x": 1, "y": 1, "color": "nope"}), Some(&id)), None);
    }
}
