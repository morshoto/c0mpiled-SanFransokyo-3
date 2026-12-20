import bpy, math, os
from mathutils import Vector
root=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete(use_global=False)
s=bpy.context.scene; s.render.engine='CYCLES'; s.cycles.samples=1
s.render.resolution_x=1280; s.render.resolution_y=720; s.render.resolution_percentage=75
s.render.fps=15; s.frame_end=150
s.world.use_nodes=True; s.world.node_tree.nodes.get('Background').inputs['Color'].default_value=(0.003,0.004,0.009,1); s.world.node_tree.nodes.get('Background').inputs['Strength'].default_value=1; s.view_settings.view_transform='Standard'
# Screen is an emission-mapped UI sequence in 3D space.
bpy.ops.mesh.primitive_plane_add(size=2); screen=bpy.context.object; screen.name='Animated interface'; screen.scale=(7.4,4.1625,1); screen.rotation_euler=(math.radians(4),math.radians(-8),math.radians(1))
m=bpy.data.materials.new('Interface sequence'); m.diffuse_color=(1,1,1,1); m.use_nodes=True
nodes=m.node_tree.nodes; nodes.clear(); out=nodes.new('ShaderNodeOutputMaterial'); emission=nodes.new('ShaderNodeEmission'); texture=nodes.new('ShaderNodeTexImage'); texture.image=bpy.data.images.load(os.path.join(root,'assets/ui/0001.png')); texture.image.source='SEQUENCE'; texture.image_user.frame_duration=150; texture.image_user.use_auto_refresh=True
m.node_tree.links.new(texture.outputs['Color'],emission.inputs['Color']); m.node_tree.links.new(emission.outputs[0],out.inputs['Surface']); screen.data.materials.append(m)
bpy.ops.object.camera_add(location=(0,0,14.3)); cam=bpy.context.object; cam.data.lens=50; s.camera=cam
cam.location=(.3,-.15,25.5); cam.keyframe_insert(data_path='location',frame=1); cam.location=(-.15,.1,24.5); cam.keyframe_insert(data_path='location',frame=150)
s.render.image_settings.file_format='PNG'; s.render.filepath=os.path.join(root,'renders/frame_')
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(root,'framekit-cinematic.blend'))
bpy.ops.render.render(animation=True)
