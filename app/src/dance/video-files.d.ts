// ビルドのとき、ファイルの場所（URL）に置きかわる（vite の ?url）
declare module "*?url" {
  const url: string;
  export default url;
}
