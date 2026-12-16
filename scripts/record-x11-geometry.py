#!/usr/bin/env python3
"""Record real geometry from a user-selected X11 window. Optional video captures entire screen."""
import argparse, csv, os, re, shutil, subprocess, time
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--window',required=True,help='X11 window id from xwininfo (hex)');p.add_argument('--seconds',type=int,default=30);p.add_argument('--out',type=Path,default=Path('rooz-x11-check'));p.add_argument('--video',action='store_true',help='Record whole X display, including other windows; only enable if safe');a=p.parse_args()
if not re.fullmatch(r'0x[0-9a-fA-F]+',a.window):p.error('Use hexadecimal X11 window id')
if not os.environ.get('DISPLAY') or os.environ.get('XDG_SESSION_TYPE','x11')!='x11':p.error('Run inside an X11 session')
if not 1<=a.seconds<=300:p.error('seconds must be between 1 and 300')
a.out.mkdir(parents=True,exist_ok=True)
def run(*args):return subprocess.run(args,capture_output=True,text=True,timeout=3).stdout
with (a.out/'environment.txt').open('w') as f:
 for cmd in [('xrandr','--current'),('xprop','-id',a.window,'_NET_FRAME_EXTENTS','_NET_WM_STATE','_NET_WM_WINDOW_TYPE'),('xwininfo','-id',a.window),('xdpyinfo',)]:
  if shutil.which(cmd[0]):f.write(' '.join(cmd)+'\n'+run(*cmd)+'\n')
video=None
if a.video:
 if not shutil.which('ffmpeg'):p.error('ffmpeg required for video')
 print('Recording the entire X11 display. Close private windows first.',flush=True)
 video=subprocess.Popen(['ffmpeg','-nostdin','-loglevel','error','-f','x11grab','-framerate','25','-i',os.environ['DISPLAY'],'-t',str(a.seconds),'-c:v','libx264','-preset','ultrafast',str(a.out/'screen.mkv')])
start=time.monotonic();print('Drag one edge/corner at a time; log timestamps and direction separately.',flush=True)
try:
 with (a.out/'geometry.csv').open('w',newline='') as f:
  w=csv.writer(f);w.writerow(['seconds','x','y','width','height','right','bottom'])
  while time.monotonic()-start<a.seconds:
   text=run('xwininfo','-id',a.window);fields=[re.search(k+r':\s*(-?\d+)',text) for k in ['Absolute upper-left X','Absolute upper-left Y','Width','Height']]
   if not all(fields):break
   x,y,width,height=[int(m.group(1)) for m in fields];w.writerow([round(time.monotonic()-start,4),x,y,width,height,x+width,y+height]);f.flush();time.sleep(.04)
finally:
 if video:video.wait(timeout=10)
print(a.out.resolve())
