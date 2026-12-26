export interface ReferenceItem {
  id: string;
  citation: string;
  href?: string;
}

/** Primary sources, specifications, codec implementations and related work. */
export const REFERENCES: ReferenceItem[] = [
  {
    id: "ref-1",
    citation:
      "ITU-T Recommendation H.264 (V15) (08/2024), Advanced video coding for generic audiovisual services. International Telecommunication Union, 2024.",
    href: "https://www.itu.int/rec/T-REC-H.264-202408-S/en",
  },
  {
    id: "ref-2",
    citation:
      "T. Wiegand, G. J. Sullivan, G. Bjontegaard, and A. Luthra, “Overview of the H.264/AVC Video Coding Standard,” IEEE Transactions on Circuits and Systems for Video Technology, vol. 13, no. 7, pp. 560–576, Jul. 2003.",
    href: "https://doi.org/10.1109/TCSVT.2003.815165",
  },
  {
    id: "ref-3",
    citation:
      "G. J. Sullivan, P. N. Topiwala, and A. Luthra, “The H.264/AVC advanced video coding standard: overview and introduction to the fidelity range extensions,” Proc. SPIE 5558, 2004.",
    href: "https://doi.org/10.1117/12.564457",
  },
  {
    id: "ref-4",
    citation:
      "I. E. G. Richardson, The H.264 Advanced Video Compression Standard, 2nd ed. Chichester, UK: John Wiley & Sons, 2010. ISBN 978-0-470-51692-8.",
  },
  {
    id: "ref-5",
    citation:
      "I. E. G. Richardson, “H.264 / MPEG-4 Part 10: Transform & Quantization,” Vcodex technical report.",
    href: "https://www.vcodex.com/h264avc-4x4-transform-and-quantization/",
  },
  {
    id: "ref-6",
    citation: "Joint Video Team, H.264/AVC Reference Software JM (Joint Model). Fraunhofer HHI.",
    href: "https://iphome.hhi.de/suehring/tml/",
  },
  {
    id: "ref-7",
    citation:
      "x264 project, “x264 — a free software library and command-line encoder for H.264/MPEG-4 AVC,” VideoLAN.",
    href: "https://www.videolan.org/developers/x264.html",
  },
  {
    id: "ref-8",
    citation:
      "L. Merritt and R. Vanam, “Improved Rate Control and Motion Estimation for H.264 Encoder,” IEEE International Conference on Image Processing (ICIP), 2007.",
    href: "https://doi.org/10.1109/ICIP.2007.4379827",
  },
  {
    id: "ref-9",
    citation:
      "J. Garrett-Glaser, “A novel macroblock-tree algorithm for high-performance optimization of dependent video coding in H.264/AVC,” 2011.",
    href: "https://huyunf.github.io/blogs/2017/12/06/x264_slice_type_decision/MBtree%20paper.pdf",
  },
  {
    id: "ref-10",
    citation: "Cisco Systems, OpenH264 2.7.0 — open-source H.264/AVC encoder and decoder.",
    href: "https://github.com/cisco/openh264",
  },
  {
    id: "ref-11",
    citation: "FFmpeg project, FFmpeg n9.1 and libavcodec (H.264 decoder, libx264 wrapper).",
    href: "https://ffmpeg.org/",
  },
  {
    id: "ref-12",
    citation: "W3C, “WebGPU,” W3C Candidate Recommendation Draft.",
    href: "https://www.w3.org/TR/webgpu/",
  },
  {
    id: "ref-13",
    citation: "W3C, “WebGPU Shading Language (WGSL),” W3C Candidate Recommendation Draft.",
    href: "https://www.w3.org/TR/WGSL/",
  },
  {
    id: "ref-14",
    citation:
      "N. Wu, M. Wen, H. Su, J. Ren, and C. Zhang, “A Parallel H.264 Encoder with CUDA: Mapping and Evaluation,” IEEE 18th International Conference on Parallel and Distributed Systems (ICPADS), 2012.",
    href: "https://doi.org/10.1109/ICPADS.2012.46",
  },
  {
    id: "ref-15",
    citation:
      "M. U. Shahid, A. Ahmed, M. Martina, G. Masera, and E. Magli, “Parallel H.264/AVC Fast Rate-Distortion Optimized Motion Estimation by Using a Graphics Processing Unit and Dedicated Hardware,” IEEE Transactions on Circuits and Systems for Video Technology, vol. 25, no. 4, 2015.",
    href: "https://doi.org/10.1109/TCSVT.2014.2351111",
  },
  {
    id: "ref-16",
    citation:
      "H. Su, M. Wen, N. Wu, J. Ren, and C. Zhang, “Efficient Parallel Video Processing Techniques on GPU: From Framework to Implementation,” The Scientific World Journal, 2014.",
    href: "https://doi.org/10.1155/2014/716020",
  },
  {
    id: "ref-17",
    citation:
      "R. Rodríguez-Sánchez, J. L. Martínez, G. Fernández-Escribano, J. L. Sánchez, and J. M. Claver, “A Fast GPU-Based Motion Estimation Algorithm for H.264/AVC,” Lecture Notes in Computer Science, 2012.",
    href: "https://doi.org/10.1007/978-3-642-27355-1_51",
  },
  {
    id: "ref-18",
    citation:
      "A. Fuentes-Alventosa, J. Gómez-Luna, J. M. González-Linares, N. Guil, and R. Medina-Carnicer, “CAVLCU: an efficient GPU-based implementation of CAVLC,” The Journal of Supercomputing, 2021.",
    href: "https://doi.org/10.1007/s11227-021-04183-8",
  },
  {
    id: "ref-19",
    citation:
      "D. Yeo and H. Shin, “High Throughput Parallel Decoding Method for H.264/AVC CAVLC,” ETRI Journal, 2009.",
    href: "https://doi.org/10.4218/etrij.09.0109.0110",
  },
  {
    id: "ref-20",
    citation:
      "J. Zhao and A. Segall, “Parallel entropy decoding for high-resolution video coding,” Proc. SPIE 7073, 2008.",
    href: "https://doi.org/10.1117/12.805635",
  },
  {
    id: "ref-21",
    citation:
      "D. F. de Souza, A. Ilic, N. Roma, and L. Sousa, “GHEVC: An Efficient HEVC Decoder for Graphics Processing Units,” IEEE Transactions on Multimedia, vol. 19, no. 3, 2017.",
    href: "https://doi.org/10.1109/TMM.2016.2625261",
  },
  {
    id: "ref-22",
    citation:
      "D. Liu, Y. Li, J. Lin, H. Li, and F. Wu, “Deep Learning-Based Video Coding: A Review and a Case Study,” ACM Computing Surveys, vol. 53, no. 1, 2020.",
    href: "https://doi.org/10.1145/3368405",
  },
  {
    id: "ref-23",
    citation:
      "S. Ma, J. Gao, R. Wang, J. Chang, Q. Mao, Z. Huang, and C. Jia, “Overview of intelligent video coding: from model-based to learning-based approaches,” Visual Intelligence, 2023.",
    href: "https://doi.org/10.1007/s44267-023-00018-7",
  },
  {
    id: "ref-24",
    citation:
      "J. Žádník, M. Mäkitalo, J. Vanne, and P. Jääskeläinen, “Image and Video Coding Techniques for Ultra-low Latency,” ACM Computing Surveys, 2022.",
    href: "https://doi.org/10.1145/3512342",
  },
  {
    id: "ref-25",
    citation: "Deno Land, “Deno — a modern runtime for JavaScript and TypeScript.”",
    href: "https://deno.com/",
  },
];

export const REPO_URL = "https://github.com/BanguDevClub/WVC";
