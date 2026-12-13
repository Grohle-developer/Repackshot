//! L8: the diffuse and specular weights of a light, its light link and its shadow link.

use super::tests::{
    black_world, box_mesh, film_mean, floor_quad, lambert, mean_where, ortho_down, render,
    render_tweaked, settings,
};
use super::*;
use crate::image::Film;
use crate::light::Techniques;
use crate::render::TileRect;
use crate::scene::{
    Camera, Geometry, Instance, Light, LightKind, LightLink, Material, PartSet, Transform,
    LIGHT_FLAG_GLOSSY, LIGHT_FLAG_NO_SHADOW,
};

/// A floor (instance 0) and a box beside it (instance 1) of one material, a panel above them and
/// nothing else, seen from above: the left half of the picture is the floor, the right half the
/// top of the box. `link` is the panel's.
fn two_parts(material: Material, link: Option<LightLink>, depth: u32) -> Scene {
    let mut scene = Scene {
        camera: ortho_down(0.0, 0.0, 300.0),
        materials: vec![material],
        geometry: Geometry::new(
            vec![
                floor_quad(2000.0),
                box_mesh(Vec3::new(10.0, -200.0, 0.0), Vec3::new(200.0, 200.0, 60.0)),
            ],
            vec![
                Instance::new(0, Transform::IDENTITY, 0),
                Instance::new(1, Transform::IDENTITY, 0),
            ],
        )
        .expect("geometry"),
        lights: vec![Light {
            kind: LightKind::Rect,
            position: Vec3::new(-100.0, 0.0, 700.0),
            direction: Vec3::new(0.2, 0.0, -1.0).normalize(),
            up: Vec3::new(0.0, 1.0, 0.0),
            size_x: 500.0,
            size_y: 500.0,
            power: 30.0,
            flags: LIGHT_FLAG_GLOSSY,
            ..Light::default()
        }],
        environment: black_world(),
        render: settings(8, 8),
        ..Scene::default()
    };
    scene.render.max_depth = depth;
    scene.light_links = link.map(|l| vec![l]);
    scene
}

fn plastic() -> Material {
    Material {
        base_color: Rgb::splat(0.6),
        roughness: 0.3,
        ior: 1.5,
        ..Material::default()
    }
}

fn metal() -> Material {
    Material {
        base_color: Rgb::splat(0.9),
        metallic: 1.0,
        roughness: 0.25,
        ..Material::default()
    }
}

fn weights(diffuse: f32, specular: f32) -> Option<LightLink> {
    Some(LightLink {
        diffuse,
        specular,
        ..LightLink::default()
    })
}

/// The picture of `scene`, every channel of every pixel.
fn picture(scene: &Scene, spp: u32) -> Vec<f32> {
    render(scene, spp).resolve()
}

fn mean(p: &[f32]) -> f64 {
    p.iter().map(|&v| f64::from(v)).sum::<f64>() / p.len() as f64
}

#[test]
fn the_weights_split_the_light_into_two_that_add_up_to_it() {
    // Linear in the weights: the same samples with (1, 0) and with (0, 1) add up to the plain
    // render, pixel by pixel, with bounces (so BSDF-sampled hits of the panel count too).
    for material in [plastic(), metal()] {
        let plain = picture(&two_parts(material.clone(), None, 4), 64);
        let d = picture(&two_parts(material.clone(), weights(1.0, 0.0), 4), 64);
        let s = picture(&two_parts(material.clone(), weights(0.0, 1.0), 4), 64);
        let both = picture(&two_parts(material.clone(), weights(1.0, 1.0), 4), 64);
        assert_eq!(plain, both, "weights of 1 and 1 change nothing");
        let worst = plain
            .iter()
            .zip(d.iter().zip(&s))
            .map(|(&p, (&a, &b))| ((a + b) - p).abs() / (p.abs() + 1.0e-3))
            .fold(0.0f32, f32::max);
        assert!(worst < 2.0e-4, "diffuse + specular vs plain: {worst}");
        assert!(mean(&plain) > 0.01, "the scene is lit");
    }
}

#[test]
fn no_diffuse_keeps_the_highlight_and_no_specular_keeps_the_body() {
    // A matte part: the diffuse weight is all of it (the specular one changes nothing).
    let matte = lambert(0.7);
    let plain = mean(&picture(&two_parts(matte.clone(), None, 1), 256));
    let no_specular = mean(&picture(
        &two_parts(matte.clone(), weights(1.0, 0.0), 1),
        256,
    ));
    let no_diffuse = mean(&picture(&two_parts(matte, weights(0.0, 1.0), 1), 256));
    assert!(plain > 0.01);
    assert!(
        (no_specular / plain - 1.0).abs() < 1.0e-4,
        "{no_specular} vs {plain}"
    );
    assert_eq!(
        no_diffuse, 0.0,
        "a matte surface has nothing but the diffuse lobe"
    );
    // A metal: nothing but specular lobes, so the reverse.
    let metal_plain = mean(&picture(&two_parts(metal(), None, 1), 1024));
    let metal_no_diffuse = mean(&picture(&two_parts(metal(), weights(0.0, 1.0), 1), 1024));
    let metal_no_specular = mean(&picture(&two_parts(metal(), weights(1.0, 0.0), 1), 1024));
    assert!(
        metal_plain > 0.001,
        "the metal shows the panel: {metal_plain}"
    );
    assert!((metal_no_diffuse / metal_plain - 1.0).abs() < 1.0e-4);
    assert_eq!(metal_no_specular, 0.0);
    // A plastic has both: each weight takes away its own part, and half of each is half of it.
    let p = |w| mean(&picture(&two_parts(plastic(), w, 1), 1024));
    let (plain, only_d, only_s) = (p(None), p(weights(1.0, 0.0)), p(weights(0.0, 1.0)));
    assert!(only_d > 0.0 && only_s > 0.0 && only_d < plain && only_s < plain);
    assert!(((only_d + only_s) / plain - 1.0).abs() < 1.0e-3);
    let half = p(weights(0.5, 0.5));
    assert!((half / plain - 0.5).abs() < 1.0e-3, "{half} vs {plain}");
}

#[test]
fn a_light_reached_through_transmission_counts_as_specular() {
    // A glass sphere over the floor under the panel: the light the floor gets through the glass
    // came by a transmission lobe at the sphere, which is specular, so a specular weight of 0
    // takes it away and a diffuse weight of 0 keeps it. (The light is only found through the glass
    // by BSDF-sampled paths, from the floor: the floor's own diffuse lobe is what scatters them.)
    let glass = Material {
        base_color: Rgb::WHITE,
        roughness: 0.0,
        transmission: 1.0,
        ior: 1.5,
        ..Material::default()
    };
    let scene = |w: Option<LightLink>| {
        let mut s = two_parts(lambert(0.7), w, 6);
        s.materials.push(glass.clone());
        s.geometry = Geometry::new(
            vec![
                floor_quad(2000.0),
                crate::example::icosphere(Vec3::new(0.0, 0.0, 60.0), 50.0, 4),
            ],
            vec![
                Instance::new(0, Transform::IDENTITY, 0),
                Instance::new(1, Transform::IDENTITY, 1),
            ],
        )
        .expect("geometry");
        s
    };
    let whole = |w| mean_where(&render(&scene(w), 512), 1, |_, _| true);
    let (plain, no_specular, no_diffuse) = (
        whole(None),
        whole(weights(1.0, 0.0)),
        whole(weights(0.0, 1.0)),
    );
    assert!(plain > 0.0);
    // The panel lights the floor by next-event estimation (diffuse), and the rest goes through
    // or off the glass (specular): with no specular weight what the glass gave is gone.
    assert!(no_specular < plain, "{no_specular} < {plain}");
    assert!(no_diffuse < plain && no_diffuse >= 0.0, "{no_diffuse}");
    // Linear: the two halves are the whole.
    assert!(
        ((no_specular + no_diffuse) / plain - 1.0).abs() < 1.0e-3,
        "{no_specular} + {no_diffuse} vs {plain}"
    );
}

#[test]
fn light_linking_lights_only_the_linked_parts_or_all_but_them() {
    let left = |film: &Film| mean_where(film, 1, |x, _| x < 3);
    let right = |film: &Film| mean_where(film, 1, |x, _| x >= 5);
    let link = |include, part| {
        Some(LightLink {
            lit: Some(PartSet::new(include, [part])),
            ..LightLink::default()
        })
    };
    let plain = render(&two_parts(plastic(), None, 1), 256);
    let (l0, r0) = (left(&plain), right(&plain));
    assert!(l0 > 0.0 && r0 > 0.0);
    // Only the box: the floor gets none of it.
    let only_box = render(&two_parts(plastic(), link(true, Some(1)), 1), 256);
    assert_eq!(left(&only_box), 0.0);
    assert!((right(&only_box) / r0 - 1.0).abs() < 1.0e-4);
    // All but the box: the reverse.
    let not_box = render(&two_parts(plastic(), link(false, Some(1)), 1), 256);
    assert!((left(&not_box) / l0 - 1.0).abs() < 1.0e-4);
    assert_eq!(right(&not_box), 0.0);
    // The floor mesh is instance 0.
    let only_floor = render(&two_parts(plastic(), link(true, Some(0)), 1), 256);
    assert_eq!(right(&only_floor), 0.0);
    assert!((left(&only_floor) / l0 - 1.0).abs() < 1.0e-4);
    // The studio floor is a part of its own, `None`: a link that leaves it out darkens it.
    let studio = |part| {
        let mut s = two_parts(plastic(), link(true, part), 1);
        s.geometry = Geometry::new(
            vec![box_mesh(
                Vec3::new(10.0, -200.0, 0.0),
                Vec3::new(200.0, 200.0, 60.0),
            )],
            vec![Instance::new(0, Transform::IDENTITY, 0)],
        )
        .expect("geometry");
        s.floor = crate::scene::Floor {
            mode: crate::scene::FloorMode::Visible,
            z: 0.0,
            color: Rgb::splat(0.6),
        };
        render(&s, 256)
    };
    let (with_floor, with_box) = (studio(None), studio(Some(0)));
    assert!(left(&with_floor) > 0.0 && right(&with_floor) == 0.0);
    assert!(left(&with_box) == 0.0 && right(&with_box) > 0.0);
    // And the BSDF-sampled side of it follows (a metal: the panel found by both techniques).
    let metal_plain = render(&two_parts(metal(), None, 1), 1024);
    let metal_box = render(&two_parts(metal(), link(true, Some(1)), 1), 1024);
    let mr = right(&metal_plain);
    assert!(left(&metal_plain) + mr > 0.0);
    assert_eq!(left(&metal_box), 0.0);
    assert!((right(&metal_box) / mr - 1.0).abs() < 1.0e-3);
}

#[test]
fn bsdf_and_light_sampling_agree_with_weights_and_links() {
    // MIS stays consistent: next-event estimation alone, BSDF sampling alone and both weighted
    // converge to the same image with the weights and a link on the panel.
    let link = Some(LightLink {
        diffuse: 0.5,
        specular: 0.25,
        lit: Some(PartSet::new(false, [Some(1)])),
        ..LightLink::default()
    });
    let scene = two_parts(plastic(), link, 1);
    let tile = TileRect {
        x: 0,
        y: 0,
        w: 8,
        h: 8,
    };
    let m = |techniques| {
        film_mean(&render_tweaked(&scene, tile, 4096, |l| {
            l.techniques = techniques;
            l.per_point = true;
        }))
    };
    let (both, lights, bsdf) = (
        m(Techniques::Mis),
        m(Techniques::LightsOnly),
        m(Techniques::BsdfOnly),
    );
    assert!(both > 0.01);
    assert!(
        (lights / both - 1.0).abs() < 0.015,
        "lights only {lights} vs MIS {both}"
    );
    assert!(
        (bsdf / both - 1.0).abs() < 0.015,
        "BSDF only {bsdf} vs MIS {both}"
    );
}

/// A point light over the floor with a slab (instance 1) in between, seen from under the slab,
/// direct light only; `link` is the light's.
fn slab_scene(link: Option<LightLink>) -> Scene {
    let mut scene = Scene {
        camera: Camera {
            position: Vec3::new(0.0, -1.0, 100.0),
            target: Vec3::new(0.0, 0.0, 0.0),
            up: Vec3::new(0.0, 0.0, 1.0),
            ortho: true,
            ortho_width: 2.0,
            ..Camera::default()
        },
        materials: vec![lambert(1.0)],
        geometry: Geometry::new(
            vec![
                floor_quad(2000.0),
                box_mesh(Vec3::new(-50.0, -50.0, 150.0), Vec3::new(50.0, 50.0, 160.0)),
            ],
            vec![
                Instance::new(0, Transform::IDENTITY, 0),
                Instance::new(1, Transform::IDENTITY, 0),
            ],
        )
        .expect("geometry"),
        lights: vec![Light {
            kind: LightKind::Point,
            position: Vec3::new(0.0, 0.0, 300.0),
            size_x: 0.0,
            size_y: 0.0,
            power: 6.0,
            flags: LIGHT_FLAG_GLOSSY,
            ..Light::default()
        }],
        environment: black_world(),
        render: settings(8, 8),
        ..Scene::default()
    };
    scene.render.max_depth = 1;
    scene.light_links = link.map(|l| vec![l]);
    scene
}

#[test]
fn shadow_linking_lets_only_the_listed_parts_cast_the_shadow() {
    let shadow = |include, part| {
        Some(LightLink {
            shadow: Some(PartSet::new(include, [part])),
            ..LightLink::default()
        })
    };
    let lit = |s: &Scene| mean_where(&render(s, 4), 1, |_, _| true);
    let free = {
        // The same without the slab: the floor lit by the light alone.
        let mut s = slab_scene(None);
        s.geometry = Geometry::from_meshes(vec![floor_quad(2000.0)]);
        lit(&s)
    };
    assert!(free > 0.0);
    assert_eq!(lit(&slab_scene(None)), 0.0, "the slab shadows by default");
    // The slab does not cast this light's shadow: excluded, or not among the casters.
    for link in [
        shadow(false, Some(1)),
        shadow(true, Some(7)),
        shadow(true, None),
    ] {
        let got = lit(&slab_scene(link.clone()));
        assert!(
            (got / free - 1.0).abs() < 1.0e-4,
            "{link:?}: {got} vs {free}"
        );
    }
    // The slab is the caster, or is not left out: the shadow is there.
    for link in [shadow(true, Some(1)), shadow(false, Some(7))] {
        assert_eq!(lit(&slab_scene(link.clone())), 0.0, "{link:?}");
    }
    // A light that casts no shadow at all still does not, whatever its link says.
    let mut s = slab_scene(shadow(true, Some(1)));
    s.lights[0].flags |= LIGHT_FLAG_NO_SHADOW;
    assert!((lit(&s) / free - 1.0).abs() < 1.0e-4);
}

#[test]
fn a_scene_without_links_renders_as_it_did() {
    // Weights of 1 and no links are the same bits as no section at all.
    let a = picture(&two_parts(plastic(), None, 4), 16);
    let b = picture(&two_parts(plastic(), Some(LightLink::default()), 4), 16);
    assert_eq!(a, b);
}

#[test]
fn the_links_travel_in_the_file_and_a_wrong_one_is_refused() {
    let plain = two_parts(plastic(), None, 1);
    assert!(plain.lights.len() == 1 && plain.geometry.instances().len() == 2);
    let mut scene = plain.clone();
    scene.light_links = Some(vec![LightLink {
        diffuse: 0.25,
        specular: 0.5,
        lit: Some(PartSet::new(true, [Some(0), None, Some(4000)])),
        shadow: Some(PartSet::new(false, [Some(1)])),
    }]);
    // Instance 4000 is not there: the file is refused; without it, it is read back as written.
    assert!(Scene::from_rsb(&scene.to_rsb()).is_err());
    scene.light_links.as_mut().unwrap()[0].lit = Some(PartSet::new(true, [Some(0), None]));
    let bytes = scene.to_rsb();
    assert_eq!(
        Scene::from_rsb(&bytes).expect("valid").light_links,
        scene.light_links
    );
    assert!(bytes.len() > plain.to_rsb().len(), "the section is there");
    // A scene whose lights have none writes no section.
    let mut none = plain.clone();
    none.light_links = Some(vec![LightLink::default(); 1]);
    assert_eq!(none.to_rsb(), plain.to_rsb());
    let with = |f: &dyn Fn(&mut Vec<LightLink>)| {
        let mut s = scene.clone();
        f(s.light_links.as_mut().expect("links"));
        Scene::from_rsb(&s.to_rsb())
    };
    assert!(with(&|l| l[0].diffuse = 1.5).is_err());
    assert!(with(&|l| l[0].specular = -0.1).is_err());
    let lights = plain.lights.len();
    assert!(with(&|l| l.resize(lights + 1, LightLink::default())).is_err());
    // An update replaces them.
    let mut kept = scene.clone();
    kept.update_from_rsb(&plain.to_rsb()).expect("valid");
    assert_eq!(kept.light_links, None);
}
