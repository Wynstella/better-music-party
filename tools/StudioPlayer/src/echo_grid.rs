// Adapted from Px-asen/Twilight_Echo 2174437, Apache-2.0.
// Changed card minimums and rail insets for the split music library.
#[allow(dead_code)]
pub struct GridGeometry {
    pub columns: usize,
    pub card_width: f32,
    pub column_gap: f32,
    pub row_gap: f32,
    pub card_padding: f32,
    pub name_size: f32,
    pub count_size: f32,
}

/// CSS container queries can shrink the grid even with a wide main window.
pub fn geometry(content_width: f32, viewport_width: f32, compact: bool) -> GridGeometry {
    let breakpoint = content_width.min(viewport_width);
    let (minimum, column_gap, row_gap, padding, name_size, count_size) = if breakpoint <= 640. {
        (104., 12., 12., 8., 12., 10.5)
    } else if breakpoint <= 900. {
        (128., 14., 16., 10., 13., 11.)
    } else if compact {
        (154., 10., 10., 10., 14., 11.5)
    } else {
        (162., 20., 22., 13., 14., 11.5)
    };
    let rail = if breakpoint <= 640. { 28. } else { 28. };
    // Collection grids override the base card grid's horizontal padding.
    let width = (content_width - rail).max(1.);
    let columns = (((width + column_gap) / (minimum + column_gap)).floor() as usize).max(1);
    GridGeometry {
        columns,
        card_width: ((width - column_gap * columns.saturating_sub(1) as f32) / columns as f32)
            .max(1.),
        column_gap,
        row_gap,
        card_padding: padding,
        name_size,
        count_size,
    }
}

