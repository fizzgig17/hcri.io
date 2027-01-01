import struct, math, json
eb = bytearray(8192)
def p16(o,v): eb[o:o+2]=struct.pack('<H',v&0xFFFF)
def pi16(o,v): eb[o:o+2]=struct.pack('<h',v)
def p32(o,v): eb[o:o+4]=struct.pack('<I',v&0xFFFFFFFF)
def pf(o,v): eb[o:o+4]=struct.pack('<f',v)
p16(0,4); p16(2,3); p32(4,8192)
# linearisation (stored reversed): lin0 = s + 2e-7 s^2 ; lin1 = (s + 2e-7 s^2)/4
HG=4.0
for off,g in ((4936,1.0),(4952,1.0/HG)):
    pf(off+12,0.0); pf(off+8,g); pf(off+4,g*2e-7); pf(off+0,0.0)
# filters: 36 bands, ~3.2 cells per 10 nm, gaussian weights over 16 cells
for j in range(36):
    c=12+(35-j)*3.2
    sx=max(0,min(128-16,int(round(c))-7))
    p32(2488+j*4,sx)
    for k in range(16):
        d=(sx+k)-c
        pf(2632+(j*16+k)*4, 0.55*math.exp(-(d/1.7)**2))
# factory calibration factors (ambient, emission), smooth
for j in range(36):
    pf(5256+j*4, 1.0+0.25*math.sin(j/6.0)); pf(5112+j*4, 1.2+0.2*math.cos(j/5.0)); pf(8024+j*4, 0.9+0.1*math.sin(j/3.0))
# stray light (int16, times 0.001): small negatives off diagonal falling with distance
pf(8020,0.001)
for i in range(36):
    for j in range(36):
        d=abs(i-j)
        v = 0 if d==0 else -int(round(40.0/(1+d*d)))
        if d==0: v=-30
        pi16(5428+(i*36+j)*2, v)
p16(5400,10000); p16(5402,40000); p16(5404,55000); p16(5406,60000)
pf(5408,20.0); p32(5412,0); p32(5416,0); p16(5420,0); p16(5422,0)
p32(8,0)
s=0
for i in range(0,8192,4): s=(s+struct.unpack('<I',eb[i:i+4])[0])&0xFFFFFFFF
p32(8,s)
# light shape over the 128 cells: a blue peak and a broad phosphor hump
shape=[0.05+0.55*math.exp(-((j-28)/5.0)**2)+0.95*math.exp(-((j-62)/24.0)**2)+0.1*math.exp(-((j-100)/15.0)**2) for j in range(128)]
open('eeprom.bin','wb').write(eb)
json.dump({'eeprom':list(eb),'shape':shape},open('fix.json','w'))
with open('fix.h','w') as f:
    f.write('static const unsigned char FIX_EEPROM[8192]={'+','.join(str(b) for b in eb)+'};\n')
    f.write('static const double FIX_SHAPE[128]={'+','.join(repr(x) for x in shape)+'};\n')
print('ok',s)
