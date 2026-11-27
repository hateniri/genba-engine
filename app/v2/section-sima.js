export const SIMA_FIELD_DEFINITIONS = Object.freeze({
    G00: {
        fields: ['版番号', '現場名'],
        unverified: ['実装基準版', '欄順', '版トークン', '必須／省略', '現場名長'],
    },
    I00: { fields: ['横断成果の開始'], unverified: ['識別子に続く欄', '空欄・終端カンマ'] },
    I99: { fields: ['横断成果の終了'], unverified: ['識別子に続く欄', '空欄・終端カンマ'] },
    I01: {
        fields: ['sectionName', '追加距離（確認済み利用者入力）', '中心高（確認済み利用者入力）'],
        unverified: ['欄順・必須性', '番号・測点・左右等の欄と意味'],
    },
    I02: {
        fields: ['I01 に属する横断変化点', '中心からの距離（s と中心位置から算出）', '地盤高（h）'],
        unverified: ['欄順・単位', '距離の符号／左右別表現と記載順', '点番・コード・欠損値', '桁と丸め', '重複距離'],
    },
    Z00: {
        fields: ['参考表示（status）と条件のコメント候補'],
        unverified: ['横断での許容位置・長さ・複数行・日本語', '各製品での受入・読み飛ばし可否'],
    },
    encoding: { unverified: ['Shift_JIS と CP932 の差', 'CRLF', 'BOM'] },
});

for (const definition of Object.values(SIMA_FIELD_DEFINITIONS)) {
    for (const fields of Object.values(definition)) Object.freeze(fields);
    Object.freeze(definition);
}

export const OUTPUT_SETTINGS = Object.freeze({ sima: false });
