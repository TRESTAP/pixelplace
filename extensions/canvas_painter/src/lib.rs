//! `tenant:canvas_painter` (Pixel Place): the transformer that keeps the
//! whole-canvas snapshot (`tenant:canvas_snapshot`) current. It gets the
//! snapshot in hand plus one placed pixel and its log position, applies the
//! pixel (see pixelplace_common::canvas) and answers the changed fields.
//! Single-threaded by configuration (installation concurrency 1, one batch
//! in flight), so pixels apply one at a time in log order.
//!
//! The SDK glue (reading the event's position from the call context) comes
//! with the platform change that exposes it; `paint` below is complete.

use pixelplace_common::canvas::{Canvas, Placed};
use pixelplace_common::palette_index;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

/// The snapshot's changed fields (`pixels`, `offsets`, `authors`,
/// `positions`) after one pixel, or `None` when nothing changes (load-test
/// bot, off the canvas, no colour, or a redelivery).
pub fn paint(snapshot: &Value, pixel: &Value, partition: u32, offset: u64) -> Option<Map<String, Value>> {
    let author = pixel.get("author").and_then(Value::as_str).unwrap_or("");
    if author.starts_with("bot-") {
        return None;
    }
    let x = u32::try_from(pixel.get("x")?.as_u64()?).ok()?;
    let y = u32::try_from(pixel.get("y")?.as_u64()?).ok()?;
    let colour = palette_index(pixel.get("color")?.as_str()?)?;
    let field = |name: &str| snapshot.get(name).and_then(Value::as_str);
    let positions: BTreeMap<u32, u64> = snapshot
        .get("positions")
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| Some((k.parse().ok()?, v.as_u64()?)))
                .collect()
        })
        .unwrap_or_default();
    let mut canvas = Canvas::decode(field("pixels"), field("offsets"), field("authors"), positions);
    let before = canvas.positions.clone();
    let changed = canvas.apply(&Placed { x, y, colour, author, partition, offset });
    if !changed && canvas.positions == before {
        return None;
    }
    let mut out = Map::new();
    if changed {
        let (p, o, a) = canvas.encode();
        out.insert("pixels".into(), json!(p));
        out.insert("offsets".into(), json!(o));
        out.insert("authors".into(), json!(a));
    }
    let positions: Map<String, Value> = canvas
        .positions
        .iter()
        .map(|(k, v)| (k.to_string(), json!(v)))
        .collect();
    out.insert("positions".into(), Value::Object(positions));
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn applied(snapshot: &mut Value, patch: Map<String, Value>) {
        for (k, v) in patch {
            snapshot[k] = v;
        }
    }

    #[test]
    fn pixels_accumulate_in_the_snapshot() {
        let mut snap = json!({"canvas": "main"});
        let p = paint(&snap, &json!({"x": 1, "y": 2, "color": "#e50000", "author": "ada"}), 3, 0).unwrap();
        applied(&mut snap, p);
        let p = paint(&snap, &json!({"x": 500, "y": 9, "color": "#000000"}), 5, 41).unwrap();
        applied(&mut snap, p);
        let f = |n: &str| snap[n].as_str().map(str::to_owned);
        let c = Canvas::decode(f("pixels").as_deref(), f("offsets").as_deref(), f("authors").as_deref(), BTreeMap::new());
        assert_eq!(c.pixels[2 * 512 + 1], 6);
        assert_eq!(c.pixels[9 * 512 + 500], 17);
        assert_eq!(c.offsets[9 * 512 + 500], 42);
        assert_eq!(snap["positions"], json!({"3": 1, "5": 42}));
    }

    #[test]
    fn bots_and_redeliveries_change_nothing() {
        let snap = json!({"canvas": "main"});
        assert_eq!(paint(&snap, &json!({"x": 1, "y": 1, "color": "#e50000", "author": "bot-1"}), 0, 5), None);
        let mut snap = snap;
        let p = paint(&snap, &json!({"x": 1, "y": 1, "color": "#e50000"}), 0, 5).unwrap();
        applied(&mut snap, p);
        assert_eq!(paint(&snap, &json!({"x": 1, "y": 1, "color": "#e50000"}), 0, 5), None, "redelivery");
    }

    #[test]
    fn off_canvas_pixels_still_move_the_position() {
        let snap = json!({"canvas": "main"});
        let p = paint(&snap, &json!({"x": 900, "y": 1, "color": "#e50000"}), 2, 7).unwrap();
        assert_eq!(p.get("pixels"), None);
        assert_eq!(p["positions"], json!({"2": 8}));
    }
}
