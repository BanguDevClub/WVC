/** Small helpers shared by the WebGPU encoder and decoder. */

export async function requestWvcDevice(): Promise<GPUDevice> {
  const gpu = (globalThis.navigator as Navigator | undefined)?.gpu;
  if (!gpu) throw new Error("WebGPU is not available (navigator.gpu is undefined)");
  const adapter = await gpu.requestAdapter();
  if (!adapter) throw new Error("WebGPU adapter request returned null");
  return adapter.requestDevice();
}

export async function validatePipeline(
  device: GPUDevice,
  module: GPUShaderModule,
  entryPoint: string,
  layout: GPUPipelineLayout,
  label: string,
): Promise<GPUComputePipeline> {
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === "error");
  if (errors.length > 0) {
    throw new Error(
      `${label} WGSL compile error: ${errors.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join("; ")}`,
    );
  }
  return device.createComputePipelineAsync({
    label,
    layout,
    compute: { module, entryPoint },
  });
}

/** TS 5.7+ distinguishes ArrayBufferLike from ArrayBuffer in BufferSource. */
export function asBufferSource(view: ArrayBufferView): BufferSource {
  return view as unknown as BufferSource;
}

export function storageBuffer(
  device: GPUDevice,
  size: number,
  usage: number,
  label: string,
): GPUBuffer {
  return device.createBuffer({
    label,
    size,
    usage: usage | GPUBufferUsage.STORAGE,
  });
}
