//! W1: Place highlight in the engine's frame: a pin put where the camera's ray, mirrored about a mirror ball's
//! normal at a clicked point, comes from is reflected at that point.

use super::tests::{render_tweaked, settings};
use crate::color::Rgb;
use crate::example::icosphere;
use crate::math::Vec3;
use crate::render::TileRect;
use crate::scene::{
    Camera, EnvKind, EnvPin, Environment, Geometry, Material, PinShape, Scene,
    BACKGROUND_ENVIRONMENT,
};

#[test]
fn a_pin_placed_for_a_point_of_a_mirror_ball_is_reflected_at_that_point() {
    // The click on the ball at a pixel gives the camera's ray mirrored about the ball's normal there; the
    // pin goes to that direction, turned back by the environment's rotation (the page's
    // `highlightPosition`); the render shows its reflection centred on the clicked pixel.
    let radius = 100.0f32;
    let width = 260.0f32;
    let size = 64u32;
    for (rotation, px, py) in [(0.0f32, 40u32, 20u32), (35.0, 22, 30), (-110.0, 36, 44)] {
        // The clicked point of the ball, on the side the camera sees (it looks along +Y from y = -1000).
        let x = (px as f32 + 0.5) / size as f32 * width - 0.5 * width;
        let z = 0.5 * width - (py as f32 + 0.5) / size as f32 * width;
        let y = -(radius * radius - x * x - z * z).sqrt();
        let n = Vec3::new(x, y, z) / radius;
        let d = Vec3::new(0.0, 1.0, 0.0);
        let r = d - n * (2.0 * d.dot(n));
        // The world direction back into the environment's frame, then to the pin's angles.
        let (s, c) = rotation.to_radians().sin_cos();
        let img = Vec3::new(c * r.x + s * r.y, -s * r.x + c * r.y, r.z);
        let az = img.x.atan2(-img.y).to_degrees();
        let el = img.z.asin().to_degrees();
        let scene = Scene {
            camera: Camera {
                position: Vec3::new(0.0, -1000.0, 0.0),
                target: Vec3::ZERO,
                up: Vec3::new(0.0, 0.0, 1.0),
                ortho: true,
                ortho_width: width,
                ..Camera::default()
            },
            materials: vec![Material {
                base_color: Rgb::splat(0.95),
                metallic: 1.0,
                roughness: 0.03,
                ..Material::default()
            }],
            geometry: Geometry::from_meshes(vec![icosphere(Vec3::ZERO, radius, 4)]),
            environment: Environment {
                kind: EnvKind::Flat,
                horizon: 0.0,
                strength: 1.0,
                rotation_deg: rotation,
                background_mode: BACKGROUND_ENVIRONMENT,
                pins: vec![EnvPin {
                    shape: PinShape::Disc,
                    az_deg: az,
                    el_deg: el,
                    size: [3.0, 0.0],
                    feather: 0.3,
                    stops: 2.0,
                    color: Rgb::WHITE,
                }],
                ..Environment::default()
            },
            render: settings(size, size),
            ..Scene::default()
        };
        let tile = TileRect {
            x: 0,
            y: 0,
            w: size,
            h: size,
        };
        let film = render_tweaked(&scene, tile, 256, |_| {});
        let pixels = film.resolve();
        // The brightness centroid over the ball's silhouette.
        let (mut sum, mut cx, mut cy) = (0.0f64, 0.0f64, 0.0f64);
        for yy in 0..size {
            for xx in 0..size {
                let wx = (xx as f32 + 0.5) / size as f32 * width - 0.5 * width;
                let wz = 0.5 * width - (yy as f32 + 0.5) / size as f32 * width;
                if wx * wx + wz * wz > 0.85 * radius * radius {
                    continue;
                }
                let v = f64::from(pixels[3 * (yy * size + xx) as usize + 1]);
                sum += v;
                cx += v * f64::from(xx);
                cy += v * f64::from(yy);
            }
        }
        assert!(
            sum > 0.0,
            "the pin is reflected somewhere (rotation {rotation})"
        );
        let (cx, cy) = (cx / sum, cy / sum);
        let (ex, ey) = (f64::from(px), f64::from(py));
        assert!(
            (cx - ex).abs() < 1.5 && (cy - ey).abs() < 1.5,
            "rotation {rotation}: the highlight is centred at ({cx:.1}, {cy:.1}); asked for ({ex}, {ey})"
        );
    }
}
