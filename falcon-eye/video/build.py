import json
a=json.load(open('assets.json',encoding='utf-8'))
svg=lambda k:f'<svg width="{a[k]["w"]}" height="{a[k]["h"]}" viewBox="0 0 {a[k]["w"]} {a[k]["h"]}">{a[k]["svg"]}</svg>'
s=open('video.src.html',encoding='utf-8').read()
s=s.replace('{{MEM}}',svg('mem')).replace('{{LEO}}',svg('leo')).replace('{{MAG}}',svg('mag')).replace('{{STRIP}}',''.join(f'<i style="background:{c}"></i>' for c in a['strip']))
open('video.html','w',encoding='utf-8').write(s)
