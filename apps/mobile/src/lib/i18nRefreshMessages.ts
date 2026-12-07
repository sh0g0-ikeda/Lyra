import type { UiLanguage } from '@/domain/types';

const refreshTranslations = {
  ja: {
    basicInfo: '基本情報', eyes: '目', createCharacter: 'キャラクターを新規作成',
    inspectCharacter: 'キャラクターの姿を確かめる', extractImagesQuestion: '抽出後の画像生成まで進めますか？',
    uploadCharacter: '画像をアップロードしてキャラクターを追加',
    artStyle: '画風の指定', autofillManga: '漫画の設定を自動入力', batchGenerate: '未生成の画像を一括生成',
    assetImageMinutes: '生成枚数：1枚。画像の完成には数分かかる場合があります。', assetQuoteColor: 'カラー生成',
    checkAgain: '残高を再確認', color: 'カラー生成', defaultPageGenerate: 'このページのみ生成（推奨）',
    generateCharacter: 'キャラクター画像を生成', generateColor: 'カラー生成', generateImage: '画像を生成',
    generateMono: '白黒で生成', generatePages: '漫画のページを生成', imagesOne: '生成枚数：1枚',
    imagesMinutes: '画像の完成には数分かかる場合があります。', insufficientCredits: 'クレジットが不足しています。',
    mangaAutofillImages: '各ページの画像まで一気に作る', missingImages: '未生成の画像はありません。',
    no: 'いいえ', oneShot: '読み切り', openStoreFailed: 'ストアを開けませんでした。もう一度お試しください。',
    panelAdd: 'コマを追加', pdfPreparing: 'PDFを準備中', pdfRegenerate: 'PDFを作り直す', pdfSave: 'PDFを保存', pdfSaved: 'PDFを保存しました。', pdfFailed: 'PDFを作成できませんでした。もう一度お試しください。', pdfExpired: 'PDFの有効期限が切れました。作り直してください。',
    pdfSaveAs: 'PDFとして保存', planChange: 'プランを変更', purchaseCredits: 'クレジットを購入',
    readerPromoBody: 'あなたのアイデアがすぐに脚本として出来上がります。',
    readerPromoTitle: 'ストーリーを作るなら、脚本制作ゲーム『シナリィ』でやると簡単！',
    retry: '再確認', series: 'シリーズ', yes: 'はい', manageBilling: '請求を管理', extractCharacters: '脚本からキャラ情報を抽出'
  },
  en: {
    basicInfo: 'Basic information', eyes: 'Eyes', createCharacter: 'Create a character',
    inspectCharacter: 'Check the character appearance', extractImagesQuestion: 'Generate and confirm images after extraction?',
    uploadCharacter: 'Upload an image to add a character',
    artStyle: 'Art style', autofillManga: 'Autofill manga settings', batchGenerate: 'Generate missing images',
    assetImageMinutes: 'Images: 1. Images may take a few minutes to finish.', assetQuoteColor: 'Generate image',
    checkAgain: 'Check balance again', color: 'Generate in color', defaultPageGenerate: 'Generate this page only (recommended)',
    generateCharacter: 'Generate character image', generateColor: 'Color', generateImage: 'Generate image',
    generateMono: 'Generate in black and white', generatePages: 'Generate manga pages', imagesOne: 'Images: 1',
    imagesMinutes: 'Images may take a few minutes to finish.', insufficientCredits: 'You need more credits.',
    mangaAutofillImages: 'Generate images for every page', missingImages: 'There are no missing images.',
    no: 'No', oneShot: 'One-shot', openStoreFailed: 'Could not open the store. Please try again.',
    panelAdd: 'Add panel', pdfPreparing: 'Preparing PDF', pdfRegenerate: 'Create PDF again', pdfSave: 'Save PDF', pdfSaved: 'PDF saved.', pdfFailed: 'Could not create the PDF. Please try again.', pdfExpired: 'This PDF is no longer available. Create it again.',
    pdfSaveAs: 'Save as PDF', planChange: 'Change plan', purchaseCredits: 'Buy credits',
    readerPromoBody: 'Turn your ideas into a script in no time.',
    readerPromoTitle: 'Create your story easily with the scriptwriting game Scenarii!',
    retry: 'Check again', series: 'Series', yes: 'Yes', manageBilling: 'Manage billing', extractCharacters: 'Extract characters from script'
  }
} as const;

export type RefreshMessageKey = keyof typeof refreshTranslations.ja;

export const refreshMessage = (language: UiLanguage, key: RefreshMessageKey): string =>
  refreshTranslations[language][key];
