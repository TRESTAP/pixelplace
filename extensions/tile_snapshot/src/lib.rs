//! `tenant:tile_snapshot` (Pixel Place): writes each placed pixel into the
//! tile object its subject names. The answer is a patch setting `tile` and
//! one key of `pixels`; the host merges map keys and creates the tile on its
//! first pixel (platform card 535c9aff), so nothing needs to be read. A
//! pixel whose subject is not its tile's ID, off the palette or from the
//! load test (author `bot-*`) is acknowledged without a change.

use pixelplace_common::{cell, palette_index, tile_id};
use serde_json::{Map, Value, json};
use trestap::ext::{self, ExtError, Request, Response};

/// The tile name and the `pixels` entry to set, or `None` for no change.
pub fn update(payload: &Value, subject: Option<&str>) -> Option<(String, Map<String, Value>)> {
    if payload.get("author").and_then(Value::as_str).is_some_and(|a| a.starts_with("bot-")) {
        return None;
    }
    let x = u32::try_from(payload.get("x")?.as_u64()?).ok()?;
    let y = u32::try_from(payload.get("y")?.as_u64()?).ok()?;
    let c = cell(x, y)?;
    if subject? != tile_id(&c.tile).to_string() {
        return None;
    }
    let colour = palette_index(payload.get("color")?.as_str()?)?;
    let mut pixels = Map::new();
    pixels.insert(c.index.to_string(), json!(colour));
    Some((c.tile, pixels))
}

/// The `processor` function.
pub fn snapshot(req: Request) -> Result<Response, ExtError> {
    let event = req.require_event()?;
    let Some((tile, pixels)) = update(&event.payload_json()?, event.subject()) else {
        return Ok(Response::ack());
    };
    let patch = ext::patch("tenant:pixel_tile")
        .set("tile", tile)
        .set("pixels", Value::Object(pixels))
        .build()?;
    Ok(Response::ack().patch(patch))
}

trestap::extension!(processor = snapshot);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pixel_becomes_one_key_of_its_tile() {
        let id = tile_id("t-1-0").to_string();
        let (tile, px) = update(&json!({"x": 129, "y": 1, "color": "#e50000", "author": "ada"}), Some(&id)).unwrap();
        assert_eq!(tile, "t-1-0");
        assert_eq!(Value::Object(px), json!({"129": 5}));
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
