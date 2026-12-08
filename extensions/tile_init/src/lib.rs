//! `tenant:tile_init` (Pixel Place, flow `paint`, first stage): sets `tile`
//! on the tile object the pixel's subject names, which creates the object
//! on the tile's first pixel. A pixel whose subject is not its tile's ID is
//! acknowledged without a change (it cannot create a stray object).

use pixelplace_common::{cell, tile_id};
use serde_json::Value;
use trestap::ext::{self, ExtError, Request, Response};

fn uint(v: Option<&Value>) -> Option<u32> {
    v?.as_u64().and_then(|n| u32::try_from(n).ok())
}

/// The tile name to set, or `None` when the pixel or its subject is off.
pub fn target(payload: &Value, subject: Option<&str>) -> Option<String> {
    let c = cell(uint(payload.get("x"))?, uint(payload.get("y"))?)?;
    (subject? == tile_id(&c.tile).to_string()).then_some(c.tile)
}

/// The `processor` function.
pub fn init(req: Request) -> Result<Response, ExtError> {
    let event = req.require_event()?;
    let Some(tile) = target(&event.payload_json()?, event.subject()) else {
        return Ok(Response::ack());
    };
    let patch = ext::patch("tenant:pixel_tile").set("tile", tile).build()?;
    Ok(Response::ack().patch(patch))
}

trestap::extension!(processor = init);

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_target_is_the_pixels_tile_when_the_subject_matches() {
        let id = tile_id("t-1-0").to_string();
        let p = json!({"x": 130, "y": 5, "color": "#e50000"});
        assert_eq!(target(&p, Some(&id)), Some("t-1-0".into()));
        assert_eq!(target(&json!({"x": 5, "y": 5}), Some(&id)), None, "wrong tile");
        assert_eq!(target(&p, None), None, "no subject");
        assert_eq!(target(&json!({"x": 1280, "y": 5}), Some(&id)), None, "off canvas");
    }
}
