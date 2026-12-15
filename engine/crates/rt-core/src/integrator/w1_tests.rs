//! W1: the pins of the environment through the whole integrator: multiple importance sampling,
//! pixel pins and the cost of having none.

use super::tests::{film_mean, floor_quad, lambert, ortho_down, render, render_tweaked, settings};
use crate::color::Rgb;
use crate::light::Techniques;
use crate::render::TileRect;
use crate::scene::{
    EnvKind, EnvPin, Environment, Geometry, Material, PinShape, Scene, BACKGROUND_ENVIRONMENT,
};

fn world_with(pins: Vec<EnvPin>) -> Environment {
    Environment {
        kind: EnvKind::Flat,
        horizon: 0.08,
        strength: 1.0,
        background_mode: BACKGROUND_ENVIRONMENT,
        pins,
        ..Environment::default()
    }
}

fn floor_scene(material: Material, pins: Vec<EnvPin>) -> Scene {
    Scene {
        camera: ortho_down(0.0, 0.0, 300.0),
        materials: vec![material],
        geometry: Geometry::from_meshes(vec![floor_quad(2000.0)]),
        environment: world_with(pins),
        render: settings(8, 8),
        ..Scene::default()
    }
}

fn disc(az: f32, el: f32, radius: f32, feather: f32, stops: f32) -> EnvPin {
    EnvPin {
        shape: PinShape::Disc,
        az_deg: az,
        el_deg: el,
        size: [radius, 0.0],
        feather,
        stops,
        color: Rgb::new(1.0, 0.95, 0.8),
    }
}

fn rect(az: f32, el: f32, w: f32, h: f32, feather: f32, stops: f32) -> EnvPin {
    EnvPin {
        shape: PinShape::Rect,
        az_deg: az,
        el_deg: el,
        size: [w, h],
        feather,
        stops,
        color: Rgb::WHITE,
    }
}

fn glossy(roughness: f32) -> Material {
    Material {
        base_color: Rgb::new(0.9, 0.9, 0.9),
        metallic: 1.0,
        roughness,
        ..Material::default()
    }
}

const TILE: TileRect = TileRect {
    x: 0,
    y: 0,
    w: 8,
    h: 8,
};

#[test]
fn pins_are_unbiased_with_either_technique_and_with_both() {
    // Next-event estimation alone, BSDF sampling alone and both weighted by MIS converge to the
    // same image: a diffuse floor under a small hot disc and a soft one, and a glossy floor
    // whose lobe catches a strip.
    let scenes = [
        floor_scene(
            lambert(0.8),
            vec![
                disc(30.0, 40.0, 9.0, 0.3, 1.5),
                disc(-120.0, 25.0, 25.0, 0.8, 0.0),
            ],
        ),
        floor_scene(
            glossy(0.35),
            vec![
                rect(20.0, 78.0, 50.0, 14.0, 0.4, 1.0),
                disc(0.0, 60.0, 6.0, 0.0, 2.0),
            ],
        ),
    ];
    for (i, scene) in scenes.iter().enumerate() {
        let mean = |techniques| {
            film_mean(&render_tweaked(scene, TILE, 4096, |l| {
                l.techniques = techniques;
                l.per_point = true;
            }))
        };
        let both = mean(Techniques::Mis);
        let lights_only = mean(Techniques::LightsOnly);
        let bsdf_only = mean(Techniques::BsdfOnly);
        eprintln!("scene {i}: MIS {both}, lights only {lights_only}, BSDF only {bsdf_only}");
        assert!(both > 0.1, "scene {i} is lit by its pins: {both}");
        assert!(
            (lights_only / both - 1.0).abs() < 0.015,
            "scene {i}: lights only {lights_only} vs MIS {both}"
        );
        assert!(
            (bsdf_only / both - 1.0).abs() < 0.015,
            "scene {i}: BSDF only {bsdf_only} vs MIS {both}"
        );
    }
}

#[test]
fn a_diffuse_floor_under_a_pin_gets_the_illuminance_the_pin_has() {
    // A pin straight overhead of 2^1 * pi, over a floor of albedo 0.5: the floor's radiance is
    // albedo * E / pi = 1 (the pin's cap is small, so the cosine is 1 across it) plus the dim
    // world's (0.5 * 0.08 for the world alone).
    let overhead = EnvPin {
        color: Rgb::WHITE,
        ..disc(0.0, 90.0, 6.0, 0.0, 1.0)
    };
    let mut scene = floor_scene(lambert(0.5), vec![overhead]);
    scene.environment.horizon = 0.0;
    scene.environment.strength = 1.0;
    let got = film_mean(&render(&scene, 256));
    // cos of the cap's edge is 0.9945: the mean cosine over it is within 0.3 % of 1.
    assert!((got - 1.0).abs() < 0.01, "the floor shows {got}");
}

#[test]
fn rendering_with_pins_is_deterministic() {
    let scene = floor_scene(glossy(0.4), vec![rect(0.0, 70.0, 40.0, 10.0, 0.3, 1.0)]);
    let a = render(&scene, 32).resolve();
    let b = render(&scene, 32).resolve();
    assert_eq!(a, b);
}

#[test]
fn a_pin_that_emits_nothing_changes_no_pixel() {
    // The pin of black light is no pin: the picture is the one of a world without pins, bit for bit.
    let dead = EnvPin {
        color: Rgb::BLACK,
        ..disc(0.0, 50.0, 10.0, 0.2, 2.0)
    };
    let with = floor_scene(glossy(0.4), vec![dead]);
    let without = floor_scene(glossy(0.4), vec![]);
    assert_eq!(render(&with, 16).resolve(), render(&without, 16).resolve());
}
