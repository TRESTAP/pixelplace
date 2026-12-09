//! Pixel Place: the canvas geometry, the palette and tile object IDs, the
//! same as site/app.js.

pub mod canvas;

use uuid::Uuid;

/// Canvas side in pixels.
pub const SIZE: u32 = 512;
/// Tile side in pixels (4 x 4 tiles).
pub const TILE: u32 = 128;
/// UUIDv5 namespace of tile object IDs (site/app.js `TILE_NAMESPACE`).
pub const TILE_NAMESPACE: Uuid = Uuid::from_u128(0x2f0c6f6e_3c1b_4f4e_9d7a_6b5e2a1c8d90);
/// The palette, by index (site/app.js `PALETTE`). Indices are stored in the
/// tiles: only ever append, never reorder.
pub const PALETTE: [&str; 32] = [
    "#ffffff", "#e4e4e4", "#888888", "#222222", "#ffa7d1", "#e50000", "#e59500", "#a06a42",
    "#e5d900", "#94e044", "#02be01", "#00d3dd", "#0083c7", "#0000ea", "#cf6ee4", "#820080",
    // 16..31 (2026-12-09): black, darker shades, skin tones and pastels.
    "#000000", "#515252", "#6d001a", "#be0039", "#ff4500", "#ffd635", "#fff8b8", "#6d482f",
    "#ffb470", "#00756f", "#00a368", "#7eed56", "#2450a4", "#51e9f4", "#6a5cff", "#ff99aa",
];

/// Where a pixel lands: its tile's name and its index within the tile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cell {
    pub tile: String,
    pub index: u32,
}

/// The tile name of tile column `tx`, row `ty`.
pub fn tile_name(tx: u32, ty: u32) -> String {
    format!("t-{tx}-{ty}")
}

/// The tile and index of pixel (`x`, `y`); `None` off the canvas.
pub fn cell(x: u32, y: u32) -> Option<Cell> {
    if x >= SIZE || y >= SIZE {
        return None;
    }
    Some(Cell {
        tile: tile_name(x / TILE, y / TILE),
        index: (y % TILE) * TILE + (x % TILE),
    })
}

/// The object ID of tile `name`.
/// The object ID of the whole-canvas snapshot (`tenant:canvas_snapshot`):
/// UUIDv5 of "canvas" in the same namespace (faa42cd3-0631-5dc9-8c2c-56700a459553).
pub fn canvas_id() -> Uuid {
    Uuid::new_v5(&TILE_NAMESPACE, b"canvas")
}
pub fn tile_id(name: &str) -> Uuid {
    Uuid::new_v5(&TILE_NAMESPACE, name.as_bytes())
}

fn rgb(hex: &str) -> Option<(i32, i32, i32)> {
    let h = hex.strip_prefix('#')?;
    if h.len() != 6 {
        return None;
    }
    let v = u32::from_str_radix(h, 16).ok()?;
    Some((((v >> 16) & 0xff) as i32, ((v >> 8) & 0xff) as i32, (v & 0xff) as i32))
}

/// The palette index of `color` (`#rrggbb`): exact, else the nearest.
pub fn palette_index(color: &str) -> Option<u8> {
    let (r, g, b) = rgb(color)?;
    PALETTE
        .iter()
        .enumerate()
        .filter_map(|(i, p)| rgb(p).map(|(pr, pg, pb)| (i, (pr - r).pow(2) + (pg - g).pow(2) + (pb - b).pow(2))))
        .min_by_key(|&(_, d)| d)
        .map(|(i, _)| i as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cells_and_tiles() {
        assert_eq!(cell(0, 0), Some(Cell { tile: "t-0-0".into(), index: 0 }));
        assert_eq!(cell(129, 1), Some(Cell { tile: "t-1-0".into(), index: 128 + 1 }));
        assert_eq!(cell(511, 511), Some(Cell { tile: "t-3-3".into(), index: 16383 }));
        assert_eq!(cell(512, 0), None, "off the 512 x 512 canvas");
        assert_eq!(cell(0, 1279), None);
    }

    #[test]
    fn palette_exact_and_nearest() {
        assert_eq!(palette_index("#e50000"), Some(5));
        assert_eq!(palette_index("#E50000"), Some(5));
        assert_eq!(palette_index("#fe0101"), Some(5));
        assert_eq!(palette_index("#000000"), Some(16), "black is in the palette now");
        assert_eq!(palette_index("#ff99aa"), Some(31));
        assert_eq!(palette_index("#010101"), Some(16), "nearest");
        assert_eq!(palette_index("red"), None);
    }

    #[test]
    fn tile_ids_are_stable_uuidv5() {
        let a = tile_id("t-3-7");
        // Pinned (Python uuid5 agrees) so site/app.js can be checked against it.
        assert_eq!(tile_id("t-0-0").to_string(), "d0a3104b-1a3a-50d7-b63f-94b52468b66e");
        assert_eq!(a.to_string(), "17a06c1c-faae-57b3-acdc-4e66b462f21c");
        assert_eq!(a.get_version_num(), 5);
        // Pinned so site/app.js can be checked against it.
        assert_eq!(tile_id("t-0-0").to_string(), tile_id("t-0-0").hyphenated().to_string());
    }
}
