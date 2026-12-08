//! `tenant:tile_painter` (Pixel Place, flow `paint`, second stage): the
//! transformer that writes a pixel into its tile. It gets the tile object
//! as stored plus the pixel event and answers the tile's `pixels` map with
//! the pixel set (a patch replaces a map field whole). A pixel that is not
//! on the tile in hand, or has no palette colour, changes nothing.

use pixelplace_common::{cell, palette_index};
use serde_json::{Map, Value};
use trestap::ext::{self, ExtError, Request, Response};

/// The tile's new `pixels` map, or `None` when nothing changes.
pub fn painted(tile: &Value, pixel: &Value) -> Option<Map<String, Value>> {
    let x = u32::try_from(pixel.get("x")?.as_u64()?).ok()?;
    let y = u32::try_from(pixel.get("y")?.as_u64()?).ok()?;
    let c = cell(x, y)?;
    if tile.get("tile")?.as_str()? != c.tile {
        return None;
    }
    let colour = palette_index(pixel.get("color")?.as_str()?)?;
    let mut pixels = tile
        .get("pixels")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let key = c.index.to_string();
    if pixels.get(&key).and_then(Value::as_u64) == Some(u64::from(colour)) {
        return None;
    }
    pixels.insert(key, Value::from(colour));
    Some(pixels)
}

/// The `transformer` function.
pub fn paint(req: Request) -> Result<Response, ExtError> {
    let tile = req.require_object()?.to_json()?;
    let Some(event) = req.event() else {
        return Ok(Response::ack());
    };
    let Some(pixels) = painted(&tile, &event.payload_json()?) else {
        return Ok(Response::ack());
    };
    let patch = ext::patch("tenant:pixel_tile").set("pixels", Value::Object(pixels)).build()?;
    Ok(Response::ack().patch(patch))
}

trestap::extension!(transformer = paint);

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_pixel_is_written_into_its_tile_keeping_the_others() {
        let tile = json!({"tile": "t-1-0", "pixels": {"0": 3}});
        let p = painted(&tile, &json!({"x": 129, "y": 1, "color": "#e50000"})).unwrap();
        assert_eq!(Value::Object(p), json!({"0": 3, "129": 5}));
    }

    #[test]
    fn a_new_tile_starts_empty() {
        let p = painted(&json!({"tile": "t-0-0"}), &json!({"x": 0, "y": 0, "color": "#ffffff"}));
        assert_eq!(Value::Object(p.unwrap()), json!({"0": 0}));
    }

    #[test]
    fn other_tiles_and_unchanged_pixels_change_nothing() {
        let tile = json!({"tile": "t-0-0", "pixels": {"5": 5}});
        assert_eq!(painted(&tile, &json!({"x": 200, "y": 0, "color": "#e50000"})), None);
        assert_eq!(painted(&tile, &json!({"x": 5, "y": 0, "color": "#e50000"})), None);
    }
}
