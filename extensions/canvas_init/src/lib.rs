//! `tenant:canvas_init` (Pixel Place): creates the whole-canvas snapshot
//! object once. A transformer (canvas_painter) only patches objects that
//! exist; a stand-alone processor's `set` creates one. For each pixel whose
//! subject is the canvas it answers `set {canvas: "main"}`: the first creates
//! the snapshot, later ones rewrite the same value. Installed only until the
//! object exists, then removed (scripts and terraform/canvas.tf).

use pixelplace_common::canvas_id;
use trestap::ext::{self, ExtError, Request, Response};

/// Whether this pixel names the canvas snapshot (its subject).
pub fn names_canvas(subject: Option<&str>) -> bool {
    subject == Some(canvas_id().to_string().as_str())
}

/// The `processor` function.
pub fn init(req: Request) -> Result<Response, ExtError> {
    let event = req.require_event()?;
    if !names_canvas(event.subject()) {
        return Ok(Response::ack());
    }
    let patch = ext::patch("tenant:canvas_snapshot").set("canvas", "main").build()?;
    Ok(Response::ack().patch(patch))
}

trestap::extension!(processor = init);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_canvas_subject() {
        assert!(names_canvas(Some("faa42cd3-0631-5dc9-8c2c-56700a459553")));
        assert!(!names_canvas(Some("d0a3104b-1a3a-50d7-b63f-94b52468b66e")), "a tile");
        assert!(!names_canvas(None));
    }
}
