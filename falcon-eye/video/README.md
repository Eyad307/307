# فيديو: ماذا قالت محاكاة عين الصقر عن كل فكرة

`falcon-eye-video.mp4`: فيديو مدته 93 ثانية بدقة 1920×1080 و30 إطاراً في الثانية، فيه موسيقى خلفية مولّدة بلا تعليق صوتي.

## إعادة البناء
1. `node extract.cjs`: يلتقط رسوم المحاكاة الحقيقية من `../index.html` ويحفظها في `assets.json`.
2. `python3 build.py`: يدمج الرسوم في `video.src.html` فينتج `video.html`.
3. `bash audio.sh`: يولّد الموسيقى `music.m4a` بـ ffmpeg.
4. `node render.cjs silent.mp4 30`: يصوّر الإطارات بالمتصفح.
5. `ffmpeg -i silent.mp4 -i music.m4a -c copy -shortest falcon-eye-video.mp4`: يدمج الصوت والصورة.

الأرقام في المشاهد منقولة من تشغيل المحاكاة. إذا تغيّرت الإعدادات فحدّث أرقام `video.src.html` قبل إعادة البناء.
