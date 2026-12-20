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
font='/System/Library/Fonts/Supplemental/Arial Bold.ttf'; small='/System/Library/Fonts/Supplemental/Arial.ttf'
labels=[(0,5,'ORBIT FOUNDRY','AUTONOMOUS LUNAR OPERATIONS'),(5,17,'A working lunar outpost','WORLD / KEPLER CAMPUS'),(17,30,'A cooling anomaly','HEAT / FIELD CONDITIONS'),(30,45,'A crew responds','ROVERS / RULES SIMULATION'),(45,55,'Recovery in progress','WORLD / RULES SIMULATION'),(55,65,'A clearer picture','DASHBOARD / SEPARATE RULES RUN'),(65,75,'Service restored','DELIVERY / THERMAL / POWER'),(75,85,'Evidence in context','OPERATIONS / MISSION METRICS'),(85,90,'ORBIT FOUNDRY','github.com/morshoto/c0mpiled-SanFransokyo-3')]
cur='base'
for i,(start,end,title,sub) in enumerate(labels):
 # lightweight animated entrance with a short slide into place
 x=f"110-55*max(0,1-(t-{start})/0.6)"
 nxt=f't{i}'
 filters.append(f"[{cur}]drawbox=x=0:y=790:w=1920:h=245:color=0x080c13@0.76:t=fill:enable='gte(t,{start})*lt(t,{end})',drawtext=fontfile='{font}':text='{title}':fontsize=59:fontcolor=white:x='{x}':y=825:enable='gte(t,{start})*lt(t,{end})',drawtext=fontfile='{small}':text='{sub}':fontsize=25:fontcolor=0xf2c995:x='{x}':y=915:enable='gte(t,{start})*lt(t,{end})'[{nxt}]")
 cur=nxt
filters.append(f"[{cur}]drawtext=fontfile='{small}':text='RULES  /  2x simulation':fontsize=19:fontcolor=white:box=1:boxcolor=black@0.7:x=1550:y=1034:enable='between(t,5,85)'[out]")
subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-i',src,'-i',old,'-filter_complex',';'.join(filters),'-map','[out]','-an','-c:v','libx264','-preset','veryfast','-crf','20','-pix_fmt','yuv420p','-movflags','+faststart','-y','artifacts/orbit-demo/orbit-motion.mp4'],check=True)
