//! N5: the shutter. Motion blur by giving every camera sample a time inside the exposure.
//!
//! A frame with motion carries, next to its ordinary poses (the instances' transforms and the
//! camera, which are the poses at the moment the shutter **opens**), the poses at the moment it
//! **closes** (the `MOTN` section, [`FrameMotion`]). A sample of a pixel draws one time `t` in
//! `[0, 1)` (0 the opening, 1 the closing; [`crate::sampler::DIM_TIME`], independent per pixel and
//! sample), and its whole path, the camera ray and every ray it spawns, sees the world at `t`:
//!
//! * each **moving instance** is posed at `t` between its two transforms
//!   ([`crate::geometry::Geometry::set_motion`]: the rotation by a normalised linear blend of the
//!   two quaternions, the stretch and the translation linearly; the top-level BVH holds the box
//!   the instance sweeps);
//! * the **camera** is moved rigidly from its opening pose to its pose at `t` ([`CameraMotion`]),
//!   which covers every projection and every lens (they are all defined in the camera's frame);
//! * the **lights**, the environment, the floor and the particles do not move: they are posed once
//!   for the frame (the host poses them at the middle of the exposure), so only the parts and the
//!   camera blur.
//!
//! The time is held in a thread-local ([`hold`]) for the duration of one path, which is how the
//! geometry queries (many call sites, none of which know about time) pose the instances. Outside a
//! [`hold`] the time is 0: every query that is not a camera sample (picking, the photon map, the
//! light sampling of emitters) sees the opening pose, exactly as before N5. A scene with no
//! motion never touches the thread-local, so it renders bit for bit as before.
//!
//! Only IEEE `+ - * / sqrt` are used, in a fixed order (no `sin` or `cos`), so the poses are the
//! same bits on every platform; the blend of rotations is a normalised linear one, whose
//! angular speed is not quite constant for a turn of more than about 90 degrees inside one
//! exposure (an exposure is a fraction of a frame, so it is not).

use crate::math::Vec3;
use crate::scene::Camera;
use std::cell::Cell;

thread_local! {
    static TIME: Cell<f32> = const { Cell::new(0.0) };
}

/// The shutter time of the path being traced on this thread, in `[0, 1]` (0 when none is held).
#[inline]
pub fn time() -> f32 {
    TIME.with(Cell::get)
}

/// Holds the shutter time `t` for this thread until the guard is dropped (which puts it back to 0).
#[must_use = "the time is released when the guard is dropped"]
pub struct Hold(());

/// Sets the shutter time of the path about to be traced on this thread. See [`Hold`].
#[inline]
pub fn hold(t: f32) -> Hold {
    TIME.with(|c| c.set(t));
    Hold(())
}

impl Drop for Hold {
    #[inline]
    fn drop(&mut self) {
        TIME.with(|c| c.set(0.0));
    }
}

/// A camera's placement: what [`Camera`]'s basis is made of.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CameraPose {
    /// Position of the lens centre.
    pub position: Vec3,
    /// Point looked at.
    pub target: Vec3,
    /// Approximate up direction.
    pub up: Vec3,
}

impl CameraPose {
    /// The pose of `camera`.
    pub fn of(camera: &Camera) -> CameraPose {
        CameraPose {
            position: camera.position,
            target: camera.target,
            up: camera.up,
        }
    }

    fn basis(&self) -> (Vec3, Vec3, Vec3) {
        let camera = Camera {
            position: self.position,
            target: self.target,
            up: self.up,
            ..Camera::default()
        };
        camera.basis()
    }
}

/// What a frame with motion says, besides the poses at the opening (`MOTN`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct FrameMotion {
    /// The camera's pose when the shutter closes; none: the camera does not move.
    pub camera_close: Option<CameraPose>,
    /// The transform (object to world) of instances when the shutter closes, by instance index.
    pub instances: Vec<(u32, crate::geometry::Transform)>,
}

impl FrameMotion {
    /// True when the frame holds nothing that moves.
    pub fn is_empty(&self) -> bool {
        self.camera_close.is_none() && self.instances.is_empty()
    }
}

/// A camera moving from its opening pose to its closing pose, prepared for the rigid map of
/// [`CameraMotion::ray`].
#[derive(Clone, Debug, PartialEq)]
pub struct CameraMotion {
    open: CameraPose,
    close: CameraPose,
    basis: (Vec3, Vec3, Vec3),
}

impl CameraMotion {
    /// The motion from the pose of `camera` to `close`; none when they are the same pose.
    pub fn new(camera: &Camera, close: CameraPose) -> Option<CameraMotion> {
        let open = CameraPose::of(camera);
        if open == close {
            return None;
        }
        Some(CameraMotion {
            open,
            close,
            basis: camera.basis(),
        })
    }

    /// The pose at time `t`: position, target and up blended linearly.
    pub fn pose(&self, t: f32) -> CameraPose {
        CameraPose {
            position: self.open.position.lerp(self.close.position, t),
            target: self.open.target.lerp(self.close.target, t),
            up: self.open.up.lerp(self.close.up, t),
        }
    }

    /// `(origin, direction)` of a ray of the camera at its opening pose, moved with the camera to
    /// where the camera is at time `t`. A rigid map of the camera's frame, so it is right for
    /// every projection and lens.
    pub fn ray(&self, t: f32, origin: Vec3, dir: Vec3) -> (Vec3, Vec3) {
        let (f0, r0, u0) = self.basis;
        let now = self.pose(t);
        let (f, r, u) = now.basis();
        let local = origin - self.open.position;
        let o = now.position + r * local.dot(r0) + u * local.dot(u0) + f * local.dot(f0);
        let d = r * dir.dot(r0) + u * dir.dot(u0) + f * dir.dot(f0);
        (o, d)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_time_is_held_for_a_path_and_then_released() {
        assert_eq!(time(), 0.0);
        {
            let _h = hold(0.25);
            assert_eq!(time(), 0.25);
        }
        assert_eq!(time(), 0.0);
    }

    #[test]
    fn a_moved_camera_ray_is_the_open_ray_carried_with_the_camera() {
        let open = Camera {
            position: Vec3::new(0.0, -100.0, 0.0),
            target: Vec3::ZERO,
            ..Camera::default()
        };
        let close = CameraPose {
            position: Vec3::new(40.0, -100.0, 0.0),
            target: Vec3::new(40.0, 0.0, 0.0),
            up: open.up,
        };
        let motion = CameraMotion::new(&open, close).expect("it moves");
        let ray = open.generate_ray(1.0, 0.7, 0.3, (0.0, 0.0));
        let (o0, d0) = motion.ray(0.0, ray.origin, ray.dir);
        assert!((o0 - ray.origin).length() < 1.0e-3);
        assert!((d0 - ray.dir).length() < 1.0e-5);
        // A pure translation keeps the direction and shifts the origin.
        let (o1, d1) = motion.ray(1.0, ray.origin, ray.dir);
        assert!((o1 - (ray.origin + Vec3::new(40.0, 0.0, 0.0))).length() < 1.0e-3);
        assert!((d1 - ray.dir).length() < 1.0e-5);
        assert!(CameraMotion::new(&open, CameraPose::of(&open)).is_none());
    }
}
