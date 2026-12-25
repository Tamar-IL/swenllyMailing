# pixel diff of two capture folders
import sys,glob,os
from PIL import Image,ImageChops
from concurrent.futures import ProcessPoolExecutor
A,B,O=sys.argv[1:4];os.makedirs(O,exist_ok=True)
def f(a):
    n=os.path.basename(a);b=f'{B}/{n}'
    if not os.path.exists(b): return n,None,None
    x=Image.open(a).convert('RGB');y=Image.open(b).convert('RGB')
    if x.size!=y.size: return n,'size',None
    d=ImageChops.difference(x,y).convert('L').point(lambda v:255 if v>16 else 0)
    c=d.histogram()[255]
    if c: Image.blend(y,Image.merge('RGB',(d,Image.new('L',d.size),Image.new('L',d.size))),.5).save(f'{O}/{n}')
    return n,round(100*c/(x.size[0]*x.size[1]),3),d.getbbox()
with ProcessPoolExecutor(6) as p:
    r=[x for x in p.map(f,sorted(glob.glob(A+'/*.png'))) if 'FAIL' not in x[0]]
bad=[x for x in r if x[1] is None or x[1]=='size' or x[1]>0]
print('compared',len(r),'identical',len(r)-len(bad))
for x in sorted(bad,key=lambda x:-(x[1] if isinstance(x[1],float) else 100)): print(*x)
