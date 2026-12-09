//! `tenant:canvas_painter` (Pixel Place): the transformer that keeps the
//! whole-canvas snapshot (`tenant:canvas_snapshot`) current. It gets the
//! snapshot in hand plus one placed pixel, its log position (call context)
//! and its sender's identity (`sources` grant), applies the pixel (see
//! pixelplace_common::canvas) and answers the changed fields. Single-threaded
//! by configuration (installation concurrency 1, one batch in flight), so
//! pixels apply one at a time in log order.
//!
//! Trustworthy names: the name shown for a pixel is the name the player chose
//! plus a tag from the identity of the connection that sent it (`ada #3f9c`).
//! The identity is set by the platform from the guest's token, so nobody can
//! paint under someone else's tag.

use pixelplace_common::canvas::{Canvas, Placed};
use pixelplace_common::palette_index;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use trestap::ext::{self, ExtError, Request, Response};

/// The name shown for a pixel: the chosen name and the sender's tag (the
/// first 4 hex digits of its `guest-<hex>` identity). Without an identity
/// (REST, or a missing `sources` grant) the chosen name alone.
pub fn label(name: &str, identity: Option<&str>) -> String {
    let tag: Option<String> = identity.map(|id| {
        let hex: String = id.strip_prefix("guest-").unwrap_or(id).chars().filter(char::is_ascii_hexdigit).take(4).collect();
        if hex.is_empty() { id.chars().take(4).collect() } else { hex }
    });
    match (name.trim(), tag) {
        ("", Some(t)) => format!("#{t}"),
        (n, Some(t)) => format!("{n} #{t}"),
        (n, None) => n.to_owned(),
    }
}

/// The snapshot's changed fields (`pixels`, `offsets`, `authors`,
/// `positions`) after one pixel, or `None` when nothing changes (load-test
/// bot, off the canvas, no colour, or a redelivery).
pub fn paint(snapshot: &Value, pixel: &Value, partition: u32, offset: u64, identity: Option<&str>) -> Option<Map<String, Value>> {
    let name = pixel.get("author").and_then(Value::as_str).unwrap_or("");
    if name.starts_with("bot-") {
        return None;
    }
    let author = label(name, identity);
    let author = author.as_str();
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

/// The `transformer` function: the snapshot in hand, the pixel, its position.
pub fn transform(req: Request) -> Result<Response, ExtError> {
    let snapshot = req.require_object()?.to_json()?;
    let Some(event) = req.event() else {
        return Ok(Response::ack()); // no pixel in hand (no read grant on it)
    };
    let Some(pos) = req.position() else {
        // Only calls without a stored event (test runs) lack it.
        eprintln!("warn: no log position: pixel not applied");
        return Ok(Response::ack());
    };
    let identity = event.sender_identity();
    if identity.is_none() {
        eprintln!("warn: no sender_identity at {}/{}: name shown untagged", pos.partition, pos.offset);
    }
    let Some(fields) = paint(&snapshot, &event.payload_json()?, pos.partition, pos.offset, identity) else {
        return Ok(Response::ack());
    };
    let mut patch = ext::patch("tenant:canvas_snapshot");
    for (k, v) in fields {
        patch = patch.set(&k, v);
    }
    Ok(Response::ack().patch(patch.build()?))
}
trestap::extension!(transformer = transform);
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
        let p = paint(&snap, &json!({"x": 1, "y": 2, "color": "#e50000", "author": "ada"}), 3, 0, Some("guest-3f9c0a11b2c3d4e5")).unwrap();
        applied(&mut snap, p);
        let p = paint(&snap, &json!({"x": 500, "y": 9, "color": "#000000"}), 5, 41, None).unwrap();
        applied(&mut snap, p);
        let f = |n: &str| snap[n].as_str().map(str::to_owned);
        let c = Canvas::decode(f("pixels").as_deref(), f("offsets").as_deref(), f("authors").as_deref(), BTreeMap::new());
        assert_eq!(c.pixels[2 * 512 + 1], 6);
        assert_eq!(c.pixels[9 * 512 + 500], 17);
        assert_eq!(c.offsets[9 * 512 + 500], 42);
        assert_eq!(snap["positions"], json!({"3": 1, "5": 42}));
        assert_eq!(c.names, vec!["ada #3f9c".to_string(), String::new()]);
    }

    #[test]
    fn bots_and_redeliveries_change_nothing() {
        let snap = json!({"canvas": "main"});
        assert_eq!(paint(&snap, &json!({"x": 1, "y": 1, "color": "#e50000", "author": "bot-1"}), 0, 5, None), None);
        let mut snap = snap;
        let p = paint(&snap, &json!({"x": 1, "y": 1, "color": "#e50000"}), 0, 5, None).unwrap();
        applied(&mut snap, p);
        assert_eq!(paint(&snap, &json!({"x": 1, "y": 1, "color": "#e50000"}), 0, 5, None), None, "redelivery");
    }

    #[test]
    fn off_canvas_pixels_still_move_the_position() {
        let snap = json!({"canvas": "main"});
        let p = paint(&snap, &json!({"x": 900, "y": 1, "color": "#e50000"}), 2, 7, None).unwrap();
        assert_eq!(p.get("pixels"), None);
        assert_eq!(p["positions"], json!({"2": 8}));
    }

    #[test]
    fn names_carry_the_senders_tag() {
        assert_eq!(label("ada", Some("guest-3f9c0a11b2c3d4e5")), "ada #3f9c");
        assert_eq!(label("", Some("guest-3f9c0a11b2c3d4e5")), "#3f9c");
        assert_eq!(label("ada", None), "ada", "no identity: untagged");
        assert_ne!(label("ada", Some("guest-0000aaaa")), label("ada", Some("guest-3f9c0a11")), "same name, other guest");
    }
}
