//! The whole-canvas snapshot (`tenant:canvas_snapshot`): every pixel's
//! colour, the log offset of the pixel shown in each cell, who placed it, and
//! per log partition the next offset after the snapshot. Each array is zlib
//! (deflate) compressed and stored base64 in a `bytes` field; site/app.js
//! decodes them with the browser's DecompressionStream("deflate").
//!
//! Layouts (all little-endian, cell = y * SIZE + x):
//! - `offsets`: SIZE*SIZE u32, the log offset + 1 of the pixel shown (0 = none).
//! - `offsets`: SIZE*SIZE u32, the log offset of the pixel shown (0 = none).
//! - `authors`: u16 name count, then per name u8 length + UTF-8 bytes, then
//!   SIZE*SIZE u16 name index + 1 (0 = none; the empty name is a name).
//! - `positions`: map partition -> next offset to read after the snapshot.

use crate::SIZE;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use std::collections::BTreeMap;

const CELLS: usize = (SIZE * SIZE) as usize;
/// Longest stored name (the event schema allows 32 characters).
const MAX_NAME_BYTES: usize = 255;

#[derive(Debug, Clone, PartialEq)]
pub struct Canvas {
    pub pixels: Vec<u8>,
    pub offsets: Vec<u32>,
    pub names: Vec<String>,
    pub author: Vec<u16>,
    pub positions: BTreeMap<u32, u64>,
}

impl Default for Canvas {
    fn default() -> Self {
        Canvas {
            pixels: vec![0; CELLS],
            offsets: vec![0; CELLS],
            names: Vec::new(),
            author: vec![0; CELLS],
            positions: BTreeMap::new(),
        }
    }
}

/// One placed pixel, as the snapshot applies it.
#[derive(Debug, Clone, PartialEq)]
pub struct Placed<'a> {
    pub x: u32,
    pub y: u32,
    pub colour: u8,
    pub author: &'a str,
    pub partition: u32,
    pub offset: u64,
}

impl Canvas {
    /// Apply one pixel. Its partition's position always moves past it; the
    /// cell changes unless the pixel is off the canvas or at or behind what
    /// the cell already shows (a redelivery). Returns whether the cell changed.
    pub fn apply(&mut self, p: &Placed) -> bool {
        let next = self.positions.entry(p.partition).or_insert(0);
        if p.offset + 1 > *next {
            *next = p.offset + 1;
        }
        if p.x >= SIZE || p.y >= SIZE {
            return false;
        }
        let cell = (p.y * SIZE + p.x) as usize;
        // Stored as offset + 1, so 0 can mean "none" and offset 0 is a pixel.
        let stored = u32::try_from(p.offset + 1).unwrap_or(u32::MAX);
        if stored <= self.offsets[cell] {
            return false;
        }
        self.pixels[cell] = p.colour.saturating_add(1);
        self.offsets[cell] = stored;
        self.author[cell] = self.name_index(p.author);
        true
    }

    fn name_index(&mut self, name: &str) -> u16 {
        let name = truncate(name, MAX_NAME_BYTES);
        if let Some(i) = self.names.iter().position(|n| n == name) {
            return (i + 1) as u16;
        }
        if self.names.len() >= u16::MAX as usize - 1 {
            return 0; // table full: no name
        }
        self.names.push(name.to_owned());
        self.names.len() as u16
    }

    /// The `pixels`, `offsets` and `authors` fields, base64 of zlib.
    pub fn encode(&self) -> (String, String, String) {
        let offsets: Vec<u8> = self.offsets.iter().flat_map(|o| o.to_le_bytes()).collect();
        let mut authors = Vec::with_capacity(2 + CELLS * 2);
        authors.extend_from_slice(&(self.names.len() as u16).to_le_bytes());
        for n in &self.names {
            authors.push(n.len() as u8);
            authors.extend_from_slice(n.as_bytes());
        }
        for a in &self.author {
            authors.extend_from_slice(&a.to_le_bytes());
        }
        (pack(&self.pixels), pack(&offsets), pack(&authors))
    }

    /// The snapshot from its fields (absent or broken fields: empty).
    pub fn decode(pixels: Option<&str>, offsets: Option<&str>, authors: Option<&str>, positions: BTreeMap<u32, u64>) -> Canvas {
        let mut c = Canvas { positions, ..Canvas::default() };
        if let Some(b) = pixels.and_then(unpack).filter(|b| b.len() == CELLS) {
            c.pixels = b;
        }
        if let Some(b) = offsets.and_then(unpack).filter(|b| b.len() == CELLS * 4) {
            c.offsets = b.chunks_exact(4).map(|w| u32::from_le_bytes([w[0], w[1], w[2], w[3]])).collect();
        }
        if let Some(b) = authors.and_then(unpack) {
            if let Some((names, idx)) = parse_authors(&b) {
                c.names = names;
                c.author = idx;
            }
        }
        c
    }
}

fn truncate(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn pack(raw: &[u8]) -> String {
    STANDARD.encode(miniz_oxide::deflate::compress_to_vec_zlib(raw, 6))
}

fn unpack(b64: &str) -> Option<Vec<u8>> {
    let z = STANDARD.decode(b64).ok()?;
    miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(&z, 8 * CELLS).ok()
}

fn parse_authors(b: &[u8]) -> Option<(Vec<String>, Vec<u16>)> {
    let count = u16::from_le_bytes([*b.first()?, *b.get(1)?]) as usize;
    let mut at = 2;
    let mut names = Vec::with_capacity(count);
    for _ in 0..count {
        let len = *b.get(at)? as usize;
        let s = std::str::from_utf8(b.get(at + 1..at + 1 + len)?).ok()?;
        names.push(s.to_owned());
        at += 1 + len;
    }
    let rest = b.get(at..)?;
    if rest.len() != CELLS * 2 {
        return None;
    }
    Some((names, rest.chunks_exact(2).map(|w| u16::from_le_bytes([w[0], w[1]])).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn px<'a>(x: u32, y: u32, colour: u8, author: &'a str, partition: u32, offset: u64) -> Placed<'a> {
        Placed { x, y, colour, author, partition, offset }
    }

    #[test]
    fn round_trip() {
        let mut c = Canvas::default();
        assert!(c.apply(&px(0, 0, 5, "ada", 3, 10)));
        assert!(c.apply(&px(511, 511, 0, "", 1, 7)));
        assert!(c.apply(&px(3, 2, 31, "ada", 3, 11)));
        let (p, o, a) = c.encode();
        let d = Canvas::decode(Some(&p), Some(&o), Some(&a), c.positions.clone());
        assert_eq!(d, c);
        assert_eq!(d.pixels[0], 6);
        assert_eq!(d.offsets[511 * 512 + 511], 8, "offset + 1");
        assert_eq!(d.names, vec!["ada".to_string(), String::new()]);
        assert_eq!(d.positions.get(&3), Some(&12));
        assert_eq!(d.positions.get(&1), Some(&8));
    }

    #[test]
    fn offset_zero_is_a_pixel_and_one_follows_it() {
        let mut c = Canvas::default();
        assert!(c.apply(&px(2, 2, 1, "a", 4, 0)));
        assert!(c.apply(&px(2, 2, 3, "b", 4, 1)));
        assert_eq!(c.pixels[2 * 512 + 2], 4);
        assert_eq!(c.positions.get(&4), Some(&2));
    }
    #[test]
    fn a_redelivered_or_older_pixel_changes_nothing() {
        let mut c = Canvas::default();
        assert!(c.apply(&px(1, 1, 5, "a", 0, 20)));
        assert!(!c.apply(&px(1, 1, 7, "b", 0, 20)), "redelivery");
        assert!(!c.apply(&px(1, 1, 7, "b", 0, 19)), "older");
        assert!(c.apply(&px(1, 1, 7, "b", 0, 21)));
        assert_eq!(c.pixels[512 + 1], 8);
    }

    #[test]
    fn off_canvas_changes_nothing_and_a_sparse_canvas_is_small() {
        let mut c = Canvas::default();
        assert!(!c.apply(&px(600, 1, 5, "a", 0, 1)));
        for i in 0..200 {
            c.apply(&px(i % 512, i / 512 * 3, (i % 32) as u8, "someone", 2, i as u64 + 1));
        }
        let (p, o, a) = c.encode();
        let total = p.len() + o.len() + a.len();
        assert!(total < 16_000, "sparse snapshot is {total} bytes of base64");
    }

    #[test]
    fn broken_fields_decode_as_empty() {
        let d = Canvas::decode(Some("not base64!"), None, Some(""), BTreeMap::new());
        assert_eq!(d, Canvas::default());
    }

#[cfg(test)]
mod fixture {
    use super::*;

    /// Writes a snapshot for the page's decoder check (ignored by default:
    /// `cargo test -- --ignored write_fixture`).
    #[test]
    #[ignore]
    fn write_fixture() {
        let mut c = Canvas::default();
        c.apply(&Placed { x: 0, y: 0, colour: 5, author: "ada", partition: 3, offset: 0 });
        c.apply(&Placed { x: 511, y: 511, colour: 31, author: "", partition: 1, offset: 41 });
        c.apply(&Placed { x: 10, y: 20, colour: 16, author: "zoë", partition: 3, offset: 7 });
        let (p, o, a) = c.encode();
        let pos: Vec<String> = c.positions.iter().map(|(k, v)| format!("\"{k}\":{v}")).collect();
        let json = format!("{{\"pixels\":\"{p}\",\"offsets\":\"{o}\",\"authors\":\"{a}\",\"positions\":{{{}}}}}", pos.join(","));
        std::fs::write("/home/infra/pixelplace/.tools/snapshot-fixture.json", json).unwrap();
    }
}
}
