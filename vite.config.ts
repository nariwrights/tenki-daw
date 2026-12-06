// Vite の設定。公開（GitHub Pages）では https://nariwrights.github.io/tenki-daw/ に置くので、
// ビルドと、その確認用サーバー（npm run preview）では、ファイルの場所の頭に /tenki-daw/ を付ける。
// 開発中（npm run dev）はこれまでどおり /。
import { defineConfig } from 'vite';

export default defineConfig(({ command, isPreview }) => ({
  base: command === 'build' || isPreview ? '/tenki-daw/' : '/',
}));
