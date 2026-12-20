import bpy,os
p=os.path.dirname(os.path.abspath(__file__));s=bpy.context.scene;s.render.resolution_x=1920;s.render.resolution_y=1080;s.render.fps=30;s.frame_end=2700
s.sequence_editor_create().strips.new_movie('Balanced orbit assembly',os.path.join(p,'orbit-balanced.mp4'),channel=1,frame_start=1)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(p,'orbit-balanced.blend'))
