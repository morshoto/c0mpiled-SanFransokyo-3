from PIL import Image, ImageDraw, ImageFont, ImageFilter
import math, os
W,H=1600,900
out=os.path.join(os.path.dirname(__file__),'../assets/ui'); os.makedirs(out,exist_ok=True)
font='/System/Library/Fonts/Supplemental/Arial.ttf'; bold='/System/Library/Fonts/Supplemental/Arial Bold.ttf'
def f(n,b=False): return ImageFont.truetype(bold if b else font,n)
def rr(d,box,r,fill,outline=None,width=1): d.rounded_rectangle(box,r,fill,outline,width)
def txt(d,xy,s,size=24,c='#e9ebf2',b=False): d.text(xy,s,font=f(size,b),fill=c)
def line(d,xy,fill='#303441',width=2): d.line(xy,fill=fill,width=width)
def landscape(seed):
 im=Image.new('RGB',(320,164)); p=im.load(); cols=[(77,102,145),(134,97,104),(76,120,132),(116,104,146)]
 r,g,b=cols[seed%4]
 for y in range(164):
  for x in range(320):
   h=95+25*math.sin(x/45+seed)+15*math.sin(x/17+seed*3)
   k=.50 if y>h else .75+0.25*y/164
   p[x,y]=(int(r*k),int(g*k),int(b*k))
 return im
thumb=[landscape(i) for i in range(4)]
for frame in range(150):
 t=frame/15
 im=Image.new('RGB',(W,H),'#101116'); d=ImageDraw.Draw(im)
 rr(d,(2,2,1597,897),18,'#14151b','#363944',3)
 rr(d,(2,2,1597,65),18,'#1a1b22'); d.rectangle((2,42,1597,65),fill='#1a1b22')
 for j,col in enumerate(['#ed6a5e','#f3bf4f','#62c554']): d.ellipse((26+j*26,26,38+j*26,38),fill=col)
 txt(d,(112,18),'Framekit',24,'#e8e8ed',True); txt(d,(1330,22),'CONCEPT PREVIEW',17,'#777b89')
 d.rectangle((3,66,270,896),fill='#171820'); line(d,[(270,66),(270,896)])
 txt(d,(35,108),'WORKSPACE',15,'#686d7b',True)
 for j,s in enumerate(['Overview','Agent','Projects','Media']):
  y=151+j*49
  if (t<3.4 and j==1) or (t>=6.3 and j==2): rr(d,(20,y-7,251,y+31),8,'#292a36')
  txt(d,(45,y),s,22,'#b9bdca' if j in (1,2) else '#777b89')
 txt(d,(35,760),'FRAMEKIT  /  MCP',15,'#666c7c',True)
 if t<3.4:
  txt(d,(340,130),'From intention to edit.',47,'#f1f2f7',True)
  txt(d,(340,205),'Describe the cut you have in mind.',25,'#9399a8')
  rr(d,(340,300,1490,510),16,'#20212b','#3d4050',2)
  txt(d,(375,330),'YOUR REQUEST',16,'#8f96aa',True)
  prompt='Create a rough cut from my footage.'; count=max(0,min(len(prompt),int((t-.35)*17)))
  txt(d,(375,385),prompt[:count]+('|' if count<len(prompt) and int(t*2)%2==0 else ''),34)
  rr(d,(1340,451,1454,485),12,'#655af0'); txt(d,(1368,458),'Send',18,'#ffffff',True)
  txt(d,(341,570),'A prompt becomes a plan.',23,'#777f90')
 elif t<6.3:
  txt(d,(340,130),'A connected workflow.',47,'#f1f2f7',True)
  txt(d,(340,205),'From an agent to an editable project.',25,'#9399a8')
  xs=[365,765,1165]; names=['AI agent','Framekit','Final Cut Pro']; subs=['Your intent','MCP + editing runtime','Creative control']
  for j,x in enumerate(xs):
   rr(d,(x,345,x+300,510),16,'#22232d','#454857',2)
   d.ellipse((x+25,374,x+47,396),fill=['#a6a8b5','#a398ff','#86c8f9'][j]); txt(d,(x+25,412),names[j],27,'#f1f2f7',True); txt(d,(x+25,455),subs[j],19,'#989dac')
  for x in [665,1065]:
   line(d,[(x+5,427),(x+95,427)],'#5e5a91',3); u=(t-3.4)*1.4%1; cx=int(x+5+90*u); d.ellipse((cx-5,422,cx+5,432),fill='#bbb1ff')
  txt(d,(365,590),'ONE REQUEST  /  CONNECTED TOOLS',17,'#817eaa',True)
 else:
  txt(d,(318,91),'The rough cut takes shape.',36,'#f1f2f7',True)
  txt(d,(319,140),'An illustrative timeline transformation',20,'#8e94a4')
  rr(d,(318,192,1030,500),10,'#090d18','#343846',2)
  im.paste(thumb[min(3,int((t-6.3)*1.2)%4)].resize((688,284)),(330,204))
  rr(d,(1052,192,1520,500),10,'#1c1e27','#343846',2)
  txt(d,(1080,220),'PROJECT',16,'#8d91a3',True); txt(d,(1080,259),'Rough cut',27,'#f1f2f7',True)
  txt(d,(1080,312),'Media selected',19,'#a8adbc'); txt(d,(1080,347),'Sequence assembled',19,'#a8adbc'); txt(d,(1080,414),'EDITABLE PROJECT',16,'#a49cff',True)
  rr(d,(318,527,1520,808),10,'#1b1c24','#343846',2); txt(d,(340,546),'TIMELINE',16,'#858b9d',True)
  for j in range(5): line(d,[(340+j*225,584),(340+j*225,784)],'#343744',1)
  for j in range(4):
   progress=max(0,min(1,(t-6.45-j*.34)/.45)); x=350+j*275; y=615; w=int(252*progress)
   if w>4:
    im.paste(thumb[j].resize((252,124)).crop((0,0,w,124)),(x,y)); d=ImageDraw.Draw(im); d.rectangle((x,y,x+w,y+124),outline='#7475a2',width=2)
    if w>100: txt(d,(x+10,y+8),f'CLIP 0{j+1}',15,'#ffffff',True)
  px=350+int(min(1,(t-6.3)/3.5)*1080); line(d,[(px,587),(px,780)],'#d5cfff',3)
  txt(d,(340,840),'FRAMEKIT  /  FROM INTENT TO TIMELINE',18,'#9498aa',True)
 im.save(os.path.join(out,f'{frame+1:04}.png'))
