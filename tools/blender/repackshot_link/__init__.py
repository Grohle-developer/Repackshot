# SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
# Repackshot Link: sends a collection of the Blender scene to a Repackshot running on this
# computer, so that a save here updates the model there (Repackshot's Y2 matching keeps the
# materials, labels and variants of the parts that are still there).
#
# Licence: the same as Repackshot, PolyForm Noncommercial 1.0.0 (see LICENSE in this folder).
# Written for Repackshot from scratch; it uses Blender's own glTF exporter and the Python standard
# library, and talks only to 127.0.0.1.

bl_info = {
    "name": "Repackshot Link",
    "author": "Repackshot",
    "version": (1, 0, 0),
    "blender": (4, 0, 0),
    "location": "Properties > Scene > Repackshot Link",
    "description": "Send a collection to Repackshot on this computer, on save or on a button",
    "doc_url": "https://github.com/Grohle-developer/Repackshot/blob/main/docs/LINKS.md",
    "category": "Import-Export",
}

import os
import tempfile

import bpy
from bpy.app.handlers import persistent
from bpy.props import BoolProperty, PointerProperty, StringProperty
from bpy.types import AddonPreferences, Operator, Panel

from . import link_core


def _prefs(context):
    return context.preferences.addons[__package__].preferences


def _pairing(context):
    return link_core.read_pairing(_prefs(context).data_dir)


def export_collection_glb(context, collection, path):
    """Exports the visible objects of `collection` (nested collections included) to a .glb."""
    view_layer = context.view_layer
    objects = [o for o in collection.all_objects if o.visible_get(view_layer=view_layer)]
    if not objects:
        raise link_core.LinkError("The collection '%s' has no visible objects." % collection.name)
    # The exporter takes the selection: remember it, select the collection, put it back.
    before = [o for o in view_layer.objects if o.select_get(view_layer=view_layer)]
    active = view_layer.objects.active
    try:
        for o in view_layer.objects:
            o.select_set(False, view_layer=view_layer)
        for o in objects:
            o.select_set(True, view_layer=view_layer)
        bpy.ops.export_scene.gltf(
            filepath=path,
            export_format="GLB",
            use_selection=True,
            export_apply=True,
            export_yup=True,
        )
    finally:
        for o in view_layer.objects:
            o.select_set(False, view_layer=view_layer)
        for o in before:
            o.select_set(True, view_layer=view_layer)
        view_layer.objects.active = active


def send_collection(context, collection):
    """Exports `collection` to a temporary .glb and posts it. Returns the launcher's answer."""
    pairing = _pairing(context)
    with tempfile.TemporaryDirectory(prefix="repackshot-link-") as folder:
        path = os.path.join(folder, collection.name + ".glb")
        export_collection_glb(context, collection, path)
        with open(path, "rb") as f:
            body = f.read()
    return link_core.post(pairing, body, collection.name + ".glb", collection.name)


class RepackshotLinkPreferences(AddonPreferences):
    bl_idname = __package__

    data_dir: StringProperty(
        name="Repackshot data folder",
        description="Where Repackshot keeps its data. Leave empty for the usual place; set it for a portable Repackshot (the 'data' folder next to the program)",
        subtype="DIR_PATH",
        default="",
    )

    def draw(self, context):
        layout = self.layout
        layout.prop(self, "data_dir")
        layout.label(text="Pairing file: " + link_core.pairing_path(self.data_dir))
        layout.operator("repackshot.link_pair", icon="LINKED")


class REPACKSHOT_OT_link_pair(Operator):
    bl_idname = "repackshot.link_pair"
    bl_label = "Pair with Repackshot"
    bl_description = "Read the pairing file of the running Repackshot and check that it accepts this add-on"

    def execute(self, context):
        try:
            link_core.ping(_pairing(context))
        except link_core.LinkError as e:
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        self.report({"INFO"}, "Paired with Repackshot")
        return {"FINISHED"}


class REPACKSHOT_OT_link_send(Operator):
    bl_idname = "repackshot.link_send"
    bl_label = "Send to Repackshot"
    bl_description = "Export the chosen collection as glTF and send it to Repackshot"

    def execute(self, context):
        collection = context.scene.repackshot_link_collection
        if collection is None:
            self.report({"ERROR"}, "Choose the collection to send first")
            return {"CANCELLED"}
        try:
            answer = send_collection(context, collection)
        except link_core.LinkError as e:
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        self.report({"INFO"}, "Sent %s (%d bytes)" % (answer.get("name", collection.name), answer.get("bytes", 0)))
        return {"FINISHED"}


class REPACKSHOT_PT_link(Panel):
    bl_label = "Repackshot Link"
    bl_space_type = "PROPERTIES"
    bl_region_type = "WINDOW"
    bl_context = "scene"

    def draw(self, context):
        layout = self.layout
        scene = context.scene
        layout.prop(scene, "repackshot_link_collection", text="Collection")
        layout.prop(scene, "repackshot_link_on_save")
        row = layout.row(align=True)
        row.operator("repackshot.link_send", icon="EXPORT")
        row.operator("repackshot.link_pair", text="Pair", icon="LINKED")


@persistent
def _on_save(_dummy, _depsgraph=None):
    """After a save: sends the collection when the scene asks for it. A failure is printed, never raised."""
    context = bpy.context
    scene = context.scene
    if scene is None or not scene.repackshot_link_on_save or scene.repackshot_link_collection is None:
        return
    try:
        send_collection(context, scene.repackshot_link_collection)
    except Exception as e:  # a save must never fail because of the link
        print("Repackshot Link: %s" % e)


_classes = (RepackshotLinkPreferences, REPACKSHOT_OT_link_pair, REPACKSHOT_OT_link_send, REPACKSHOT_PT_link)


def register():
    for c in _classes:
        bpy.utils.register_class(c)
    bpy.types.Scene.repackshot_link_collection = PointerProperty(type=bpy.types.Collection, name="Collection", description="The collection sent to Repackshot")
    bpy.types.Scene.repackshot_link_on_save = BoolProperty(name="Send on save", description="Send the collection to Repackshot every time the file is saved", default=False)
    bpy.app.handlers.save_post.append(_on_save)


def unregister():
    if _on_save in bpy.app.handlers.save_post:
        bpy.app.handlers.save_post.remove(_on_save)
    del bpy.types.Scene.repackshot_link_on_save
    del bpy.types.Scene.repackshot_link_collection
    for c in reversed(_classes):
        bpy.utils.unregister_class(c)
