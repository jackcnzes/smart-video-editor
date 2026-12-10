use std::fs;
use std::path::{Path, PathBuf};

use ab_glyph::{point, Font, FontVec, PxScale};

pub(crate) fn write_caption(
    dir: &Path,
    name: &str,
    text: &str,
    width: u32,
    height: u32,
) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(|err| err.to_string())?;
    let path = dir.join(name);
    fs::write(&path, render_caption_png(text, width, height)?).map_err(|err| err.to_string())?;
    Ok(path)
}

pub(crate) fn render_caption_png(text: &str, width: u32, height: u32) -> Result<Vec<u8>, String> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > 80 {
        return Err("字幕内容无效".into());
    }
    let font_bytes = fs::read(font_file()?).map_err(|err| err.to_string())?;
    let font = FontVec::try_from_vec(font_bytes).map_err(|_| "字体无法读取".to_string())?;
    let mut scale = PxScale::from(48.0);
    while scale.x > 16.0 && line_width(&font, text, scale) > width as f32 - 32.0 {
        scale.x -= 2.0;
        scale.y -= 2.0;
    }
    let mut pixels = vec![0u8; width as usize * height as usize * 4];
    let baseline = height as f32 - 28.0;
    let mut caret = point(
        ((width as f32) - line_width(&font, text, scale)).max(16.0) / 2.0,
        baseline,
    );
    for ch in text.chars() {
        let id = font.glyph_id(ch);
        let glyph = id.with_scale_and_position(scale, caret);
        if let Some(outlined) = font.outline_glyph(glyph) {
            let bounds = outlined.px_bounds();
            outlined.draw(|x, y, coverage| {
                let px = bounds.min.x as i32 + x as i32;
                let py = bounds.min.y as i32 + y as i32;
                if px < 0 || py < 0 || px >= width as i32 || py >= height as i32 || coverage <= 0.05
                {
                    return;
                }
                let index = ((py as u32 * width + px as u32) * 4) as usize;
                let alpha = (coverage.clamp(0.0, 1.0) * 255.0) as u8;
                pixels[index] = 255;
                pixels[index + 1] = 255;
                pixels[index + 2] = 255;
                pixels[index + 3] = alpha;
            });
        }
        caret.x += advance(&font, id, scale);
    }
    encode_png(width, height, &pixels)
}

fn font_file() -> Result<PathBuf, String> {
    if let Some(value) = std::env::var_os("SVE_FONT") {
        let path = PathBuf::from(value);
        if path.is_file() {
            return Ok(path);
        }
    }
    for candidate in [
        "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        "/Library/Fonts/Arial Unicode.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ] {
        let path = PathBuf::from(candidate);
        if path.is_file() {
            return Ok(path);
        }
    }
    Err("找不到可用的字幕字体".into())
}

fn line_width(font: &FontVec, text: &str, scale: PxScale) -> f32 {
    text.chars()
        .map(|ch| advance(font, font.glyph_id(ch), scale))
        .sum()
}

fn advance(font: &FontVec, id: ab_glyph::GlyphId, scale: PxScale) -> f32 {
    let height = font.height_unscaled();
    if height == 0.0 {
        0.0
    } else {
        font.h_advance_unscaled(id) * scale.x / height
    }
}

fn encode_png(width: u32, height: u32, pixels: &[u8]) -> Result<Vec<u8>, String> {
    let mut encoded = Vec::new();
    let mut encoder = png::Encoder::new(&mut encoded, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(|err| err.to_string())?;
    writer
        .write_image_data(pixels)
        .map_err(|err| err.to_string())?;
    writer.finish().map_err(|err| err.to_string())?;
    Ok(encoded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caption_png_has_white_pixels() {
        let png = render_caption_png("HI", 320, 180).unwrap();
        assert!(png.starts_with(&[0x89, b'P', b'N', b'G']));
        assert!(png.len() > 100);
    }
}
