// esbuild bündelt .wgsl als Text (--loader:.wgsl=text).
declare module '*.wgsl' {
  const code: string;
  export default code;
}
