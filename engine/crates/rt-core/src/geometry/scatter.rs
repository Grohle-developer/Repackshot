//! S1: scattered instances. A set of thousands of copies of one mesh, each given by a compact pose
//! (position, rotation as a unit quaternion, a scale per axis) instead of a 3x4 matrix, which the
//! RSB carries in one `SCAT` section and this module expands into [`Instance`]s of the one mesh.
//!
//! Nothing is copied: the mesh and its bottom-level BVH exist once, and every instance costs the
//! same few dozen bytes whatever the mesh has (the top-level BVH is over the instances' boxes).
//! Where the placements come from (random points on a surface, a minimum distance, the alignment
//! to the normal) is the host's business: the engine only draws what the file says, so the same
//! file gives the same pixels on any machine.
//!
//! The pose becomes the matrix `R · S` with only IEEE `+ - * / sqrt` in a fixed order (the same
//! bits on every platform, like [`crate::geometry::motion`]).

use super::{Instance, Transform};

/// Bytes of one pose in the file: position, quaternion `(x, y, z, w)`, scale.
pub const POSE_BYTES: usize = 40;

/// One placement of a scattered mesh.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pose {
    /// Where the mesh's origin goes, millimetres.
    pub position: [f32; 3],
    /// The rotation as a quaternion `(x, y, z, w)`. It is normalised on use; a zero one is the
    /// identity.
    pub rotation: [f32; 4],
    /// The scale along the mesh's own axes (applied before the rotation).
    pub scale: [f32; 3],
}

impl Pose {
    /// The object-to-world transform of the pose.
    pub fn transform(&self) -> Transform {
        let n = (self.rotation[0] * self.rotation[0]
            + self.rotation[1] * self.rotation[1]
            + self.rotation[2] * self.rotation[2]
            + self.rotation[3] * self.rotation[3])
            .sqrt();
        let [x, y, z, w] = if n > 0.0 && n.is_finite() {
            [
                self.rotation[0] / n,
                self.rotation[1] / n,
                self.rotation[2] / n,
                self.rotation[3] / n,
            ]
        } else {
            [0.0, 0.0, 0.0, 1.0]
        };
        let r = [
            [
                1.0 - 2.0 * (y * y + z * z),
                2.0 * (x * y - z * w),
                2.0 * (x * z + y * w),
            ],
            [
                2.0 * (x * y + z * w),
                1.0 - 2.0 * (x * x + z * z),
                2.0 * (y * z - x * w),
            ],
            [
                2.0 * (x * z - y * w),
                2.0 * (y * z + x * w),
                1.0 - 2.0 * (x * x + y * y),
            ],
        ];
        let mut rows = [[0.0f32; 4]; 3];
        for (i, row) in rows.iter_mut().enumerate() {
            for (j, v) in row.iter_mut().take(3).enumerate() {
                *v = r[i][j] * self.scale[j];
            }
            row[3] = self.position[i];
        }
        Transform::from_rows(rows)
    }
}

/// A scattered mesh: one mesh and material, many poses.
#[derive(Clone, Debug, PartialEq)]
pub struct ScatterSet {
    /// Index of the mesh (of the file's meshes).
    pub mesh: u32,
    /// Index of the material every copy has.
    pub material_id: u32,
    /// `INSTANCE_*` flags every copy has.
    pub flags: u32,
    /// The placements, in order.
    pub poses: Vec<Pose>,
}

impl ScatterSet {
    /// The instances of the set, in the order of its poses.
    pub fn instances(&self) -> Vec<Instance> {
        self.poses
            .iter()
            .map(|p| Instance {
                mesh: self.mesh,
                transform: p.transform(),
                material_id: self.material_id,
                flags: self.flags,
            })
            .collect()
    }

    /// Bytes this set takes in the file (`SCAT` payload).
    pub fn file_bytes(&self) -> usize {
        16 + POSE_BYTES * self.poses.len()
    }
}
