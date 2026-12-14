# Bentuk dress ikut jenis dalam Studio 3D (plan 007)

## Kenapa
Katalog ada 64 dress. Dalam Studio 3D, kebanyakannya nampak sama sahaja: dress midi atau maxi biasa. Ini berlaku walaupun gambar setiap satu sangat berbeza. Contohnya:
- qipao tiada kolar
- mini dress dipapar labuh macam midi
- dress halter sama dengan dress berlengan

Projek ini akan ditunjuk kepada panel dan pensyarah. Jadi setiap jenis dress perlu nampak macam jenisnya bila dipakai pada mannequin.

## Matlamat
Setiap dress dipaparkan dengan bentuk yang sepadan dengan jenis dan namanya:

| Jenis (bil. dalam katalog) | Bentuk baru |
|---|---|
| Mini dress (4) | Kain dipotong atas lutut. Badan sama macam midi. |
| Qipao pendek: nama ada "Mini" (6) | Badan ketat, kolar mandarin berdiri, kain lurus dan sempit atas lutut, belahan kecil di sisi. |
| Qipao panjang (8) | Badan dan kolar sama, kain lurus dan sempit hingga buku lali, belahan tinggi di kedua-dua sisi. |
| Dress halter: nama ada "halter" (1 maxi, 1 midi) | Bahu dan lengan terbuka. Tali naik ke tengkuk. Panjang ikut maxi atau midi. |
| Gaun one-shoulder (1) | Satu bahu bertutup, satu bahu terbuka, potongan leher serong. |
| Lehenga (5) | Kain lebih kembang hingga ke lantai, dengan blaus pendek. |
| Dupatta: nama ada "dupatta" (lehenga dan salwar, kira-kira 9) | Selendang di depan dada berbentuk V, melepasi kedua-dua bahu, dan jatuh di belakang. |

Bentuk tidak berubah untuk sari, baju kurung, dan dress midi atau maxi biasa. Kebaya kekal dengan bentuk sekarang.

## Bukan matlamat
- Lengan khas, iaitu lengan kembung (puff), lengan panjang dress, dan cape. Bentuk lengan kekal macam sekarang.
- Kebaya dengan bukaan depan.
- Corak, sulaman dan sempadan kain. Ini kerja tekstur yang berasingan, dan mungkin datang selepas ini.
- Dupatta dan kain lepas pada mannequin lelaki.
- Item baru dalam katalog.

## Anti-matlamat (gagal walaupun teknikalnya jalan)
- Badan mannequin tembus kain, terutamanya pada qipao yang ketat dan di bahagian belahan.
- Dress lama, atau baju lain, berubah bentuk.
- Bentuk baru tidak ikut ukuran badan (dada, pinggang, pinggul, bahu, berat).
- App jadi lambat, atau model jauh lebih besar. Sasaran: model perempuan bertambah tidak lebih kira-kira 3 MB.

## Cara yang dipilih
Tiga cara dipertimbangkan:
- **A. Build script (dipilih).** Bentuk dibina dalam `scripts/buildMannequinGlb.mjs`, daripada rangka badan yang sama dengan dress midi dan maxi. Yang diubah ialah panjang kain, kembang, potongan bahu, kolar dan belahan. Cara ini sama dengan kolar baju dalam plan 005. Ia cepat, tepat ikut ukuran badan, dan setiap bentuk boleh diuji satu per satu. Cuma dupatta dibuat dalam Blender (`scripts/blender/drape_cloth.py`), sama macam pallu sari, kerana ia kain lepas.
- **B. Semua dalam Blender.** Lipatan kain paling semula jadi, tetapi lambat dan susah dikawal. Pengguna setuju cara ini terlalu berat.
- **C. Satu mesh dress dengan potongan dan tekstur.** Paling cepat, tetapi kolar jadi rata, dan panjang serta kembang kain tidak boleh berubah.

## Yang telah diputuskan
- Bentuk dipilih berdasarkan jenis (tag `type:` dari katalog) dan nama item. Dengan cara ini, dress dalam wardrobe pengguna yang bernama "qipao", "cheongsam", "mini dress", "halter" atau "one-shoulder" pun dapat bentuk yang betul.
- Dupatta hanya muncul bila nama item ada perkataan "dupatta". Ini supaya ia ikut gambar.
- Dupatta guna warna item tersebut.
- Bentuk dress baru dibina untuk mannequin perempuan dan lelaki, sama macam dress sedia ada. Dupatta hanya untuk perempuan, sama macam pallu.

## Diserahkan kepada pembina
- Nama mesh, contohnya `GarmentDressMini`, `GarmentQipao`, `GarmentQipaoMini`, `GarmentDressHalter`, `GarmentDressOneShoulder`, `GarmentLehengaSkirt` dan `GarmentDupatta`.
- Cara kolar mandarin dibina. Ia boleh guna semula `addNeckBand` dalam `scripts/garments/collar.mjs`, dengan jalur yang lebih tinggi.
- Kedudukan sebenar belahan dan tali halter, berdasarkan ukuran mannequin.
- Laluan kain dupatta dalam Blender.

## Semakan
- Test untuk setiap peraturan pemilihan bentuk.
- Test yang memastikan hash mesh sedia ada tidak berubah.
- Test yang memastikan mesh baru ada semua morph badan.
- `npm test`, `npx tsc -b` dan eslint.
- `checkMannequinGlb` untuk model perempuan dan lelaki.
- Gambar dari depan dan sisi bagi sekurang-kurangnya satu dress setiap jenis, dihantar ke phone pengguna.
