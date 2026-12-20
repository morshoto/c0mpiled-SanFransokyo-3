import subprocess
src='artifacts/orbit-demo/page@593ca587ecf3d797615bdde3bd99b5e1.webm'
old='artifacts/orbit-demo/page@e1c4234be52a00019dd7b26c141245d8.webm'
# Each section has its own slow push or pull, while the footage itself remains live.
parts=[(0,0,5,1),(0,5,12,1),(0,17,13,-1),(0,30,15,1),(0,45,10,-1),(1,64,10,1),(1,74,10,-1),(1,84,10,1),(0,7,5,-1)]
filters=[]
for i,(source,start,dur,direction) in enumerate(parts):
 z='1.02+0.12*on/'+str(dur*30) if direction==1 else '1.14-0.12*on/'+str(dur*30)
 filters.append(f"[{source}:v]trim=start={start}:duration={dur},setpts=PTS-STARTPTS,fps=30,scale=1920:1080,zoompan=z='{z}':x='iw/2-iw/zoom/2+20*sin(on/140)':y='ih/2-ih/zoom/2':d=1:s=1920x1080:fps=30,setsar=1[v{i}]")
filters.append(''.join(f'[v{i}]' for i in range(len(parts)))+f'concat=n={len(parts)}:v=1:a=0[base]')
filters.append('[base]null[out]')
subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-i',src,'-i',old,'-filter_complex',';'.join(filters),'-map','[out]','-an','-c:v','libx264','-preset','veryfast','-crf','20','-pix_fmt','yuv420p','-movflags','+faststart','-y','artifacts/orbit-demo/orbit-motion-clean.mp4'],check=True)
