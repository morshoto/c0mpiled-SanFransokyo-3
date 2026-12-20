import bpy,os
p=os.path.dirname(os.path.abspath(__file__)); s=bpy.context.scene; s.render.resolution_x=1920;s.render.resolution_y=1080;s.render.fps=30;s.frame_end=2700
seq=s.sequence_editor_create();seq.strips.new_movie('Final assembly',os.path.join(p,'orbit-current.mp4'),channel=1,frame_start=1)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(p,'orbit-current.blend'))
