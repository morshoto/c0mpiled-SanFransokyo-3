import bpy, math, random
from mathutils import Vector
bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete(use_global=False)
s=bpy.context.scene
s.render.engine='CYCLES'; s.cycles.samples=4
s.render.resolution_x=1280; s.render.resolution_y=720; s.render.resolution_percentage=75
s.render.fps=24; s.frame_end=288; s.frame_step=2
s.world.color=(0.012,0.015,0.035)
s.view_settings.view_transform='AgX'
def mat(name,color,metal=0,rough=.4,emission=0):
 m=bpy.data.materials.new(name); m.diffuse_color=(*color,1); m.use_nodes=True
 p=m.node_tree.nodes.get('Principled BSDF'); p.inputs['Base Color'].default_value=(*color,1); p.inputs['Metallic'].default_value=metal; p.inputs['Roughness'].default_value=rough
 if emission: p.inputs['Emission Color'].default_value=(*color,1); p.inputs['Emission Strength'].default_value=emission
 return m
navy=mat('Midnight',(.012,.019,.042)); teal=mat('Mint',(.13,.95,.75),.4,.3,0.35); white=mat('White',(.85,.95,1),0,.4,.5); muted=mat('Muted',(.23,.38,.48),0,.4,.4); purple=mat('Violet',(.4,.24,.95),.25,.35,.2)
def cube(name,loc,scale,material,bevel=.08):
 bpy.ops.mesh.primitive_cube_add(size=1,location=loc); o=bpy.context.object; o.name=name; o.dimensions=scale; bpy.ops.object.transform_apply(location=False,rotation=False,scale=True); o.data.materials.append(material)
 if bevel:
  mod=o.modifiers.new('Soft edges','BEVEL'); mod.width=bevel; mod.segments=3; o.modifiers.new('Normals','WEIGHTED_NORMAL')
 return o
def text(body,loc,size,material):
 bpy.ops.object.text_add(location=loc); o=bpy.context.object; o.data.body=body; o.data.size=size; o.data.extrude=.005; o.data.materials.append(material); return o
def animate(o,start,end):
 original=o.location.copy(); o.location.y-=.35; o.keyframe_insert(data_path='location',frame=start); o.location=original; o.keyframe_insert(data_path='location',frame=end)
# camera looks down Z, text lies in XY plane
bpy.ops.object.camera_add(location=(0,0,18)); cam=bpy.context.object; cam.data.type='ORTHO'; cam.data.ortho_scale=16; s.camera=cam
bpy.ops.object.light_add(type='AREA',location=(0,1,8)); bpy.context.object.data.energy=1800; bpy.context.object.data.shape='DISK'; bpy.context.object.data.size=12
cube('Backdrop',(0,0,-.7),(17,10,.3),navy)
# Header and tagline
animate(text('FRAMEKIT',(-6.4,2.25,.15),1.55,white),1,24)
animate(text('VIDEO EDITING, IN MOTION',(-6.3,1.52,.15),.31,teal),12,35)
text('An agentic video editing runtime',(-6.3,.74,.15),.43,white)
text('and MCP server for Final Cut Pro.',(-6.3,.18,.15),.43,white)
# timeline panel
cube('Timeline panel',(0,-2.15,-.12),(12.8,2.15,.18),mat('Panel',(.025,.045,.08),.2),.13)
text('TIMELINE',(-6.05,-1.48,.03),.24,muted)
for j in range(3):
 y=-1.88-j*.43
 for i in range(4):
  x=-4.65+i*2.65 + (j%2)*.35
  o=cube('Clip', (x,y,.04),(2.35,.27,.12),teal if (i+j)%3==0 else purple if (i+j)%3==1 else muted,.035)
  o.scale.x=.01; o.keyframe_insert(data_path='scale',frame=20+i*7+j*4); o.scale.x=1; o.keyframe_insert(data_path='scale',frame=38+i*7+j*4)
play=cube('Playhead',(-5.9,-2.28,.2),(.035,1.45,.05),white,.01); play.keyframe_insert(data_path='location',frame=25); play.location.x=5.9; play.keyframe_insert(data_path='location',frame=270)
# floating play mark
for x,y,sz in [(4.8,1.7,.7),(5.65,.7,.32),(3.9,.6,.22)]:
 bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2,radius=sz,location=(x,y,.2)); o=bpy.context.object; o.data.materials.append(teal if sz>.5 else purple); o.rotation_euler=(0,0,0); o.keyframe_insert(data_path='rotation_euler',frame=1); o.rotation_euler=(1,1,2); o.keyframe_insert(data_path='rotation_euler',frame=288)
text('IDEA  /  EDIT  /  CREATE',(-6.3,-3.75,.1),.28,muted)
s.render.image_settings.file_format='PNG'; s.render.filepath='//frames/'
bpy.ops.wm.save_as_mainfile(filepath=bpy.path.abspath('//framekit-intro.blend'))
bpy.ops.render.render(animation=True)
