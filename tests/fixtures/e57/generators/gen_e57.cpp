// Spike fixture generator for E57 (libE57Format Simple API).
// Modes:
//   write <out.e57> <limits lo,hi|none> <scan> [<scan>...]
//     scan = name|binpath|tx,ty,tz|flags   flags: any of c i r t (color,intensity,returns,timestamp)
//     bin = float64 records of 11: x y z r g b intensity retIdx retCnt timeStamp index
//   spherical <out.e57> <bin>            (slots 0..2 = range, azimuth, elevation)
//   invalid <out.e57>                    (100 pts with invalid-state flags)
//   images <out.e57> <scanA.bin> <png>   (200 pts + 2 PNG images)
//   imageonly <out.e57> <png>            (images only, no data3D)
//   empty <out.e57>                      (one data3D header with 0 points)
//   large <out.e57> <count>              (streamed synthetic points)
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

#include <E57Format/E57SimpleWriter.h>
#include <E57Format/E57Exception.h>
#include <E57Format/E57SimpleReader.h>

namespace {

std::vector<double> readBin(const std::string &path, int64_t &count) {
  std::ifstream in(path, std::ios::binary | std::ios::ate);
  if (!in) { std::cerr << "cannot open " << path << "\n"; exit(2); }
  auto size = in.tellg();
  in.seekg(0);
  count = static_cast<int64_t>(size) / (11 * static_cast<int64_t>(sizeof(double)));
  std::vector<double> data(static_cast<size_t>(count) * 11);
  in.read(reinterpret_cast<char *>(data.data()), size);
  return data;
}

std::vector<char> readFile(const std::string &path) {
  std::ifstream in(path, std::ios::binary | std::ios::ate);
  if (!in) { std::cerr << "cannot open " << path << "\n"; exit(2); }
  auto size = in.tellg();
  in.seekg(0);
  std::vector<char> data(static_cast<size_t>(size));
  in.read(data.data(), size);
  return data;
}

std::vector<std::string> split(const std::string &s, char sep) {
  std::vector<std::string> out;
  std::string cur;
  for (char ch : s) {
    if (ch == sep) { out.push_back(cur); cur.clear(); }
    else cur += ch;
  }
  out.push_back(cur);
  return out;
}

void fillBuffers(e57::Data3DPointsDouble &buf, const std::vector<double> &rec, int64_t n,
                 bool color, bool intensity, bool returns, bool stamps) {
  for (int64_t i = 0; i < n; i++) {
    const double *r = &rec[static_cast<size_t>(i) * 11];
    buf.cartesianX[i] = r[0];
    buf.cartesianY[i] = r[1];
    buf.cartesianZ[i] = r[2];
    if (color) {
      buf.colorRed[i] = static_cast<uint16_t>(std::llround(r[3] * 65535.0));
      buf.colorGreen[i] = static_cast<uint16_t>(std::llround(r[4] * 65535.0));
      buf.colorBlue[i] = static_cast<uint16_t>(std::llround(r[5] * 65535.0));
    }
    if (intensity) buf.intensity[i] = r[6];
    if (returns) {
      buf.returnIndex[i] = static_cast<int8_t>(r[7]);
      buf.returnCount[i] = static_cast<int8_t>(r[8]);
    }
    if (stamps) buf.timeStamp[i] = r[9];
  }
}

e57::Data3D makeHeader(const std::string &name, int64_t n, double tx, double ty, double tz,
                       bool color, bool intensity, bool returns, bool stamps,
                       bool hasLimits, double lo, double hi) {
  e57::Data3D header;
  header.name = name;
  header.pointCount = static_cast<size_t>(n);
  header.pose.translation.x = tx;
  header.pose.translation.y = ty;
  header.pose.translation.z = tz;
  header.pose.rotation.w = 1.0;
  header.pointFields.cartesianXField = true;
  header.pointFields.cartesianYField = true;
  header.pointFields.cartesianZField = true;
  header.pointFields.pointRangeNodeType = e57::NumericalNodeType::Double;
  if (color) {
    header.pointFields.colorRedField = true;
    header.pointFields.colorGreenField = true;
    header.pointFields.colorBlueField = true;
    header.colorLimits.colorRedMinimum = 0.0;
    header.colorLimits.colorRedMaximum = 65535.0;
    header.colorLimits.colorGreenMinimum = 0.0;
    header.colorLimits.colorGreenMaximum = 65535.0;
    header.colorLimits.colorBlueMinimum = 0.0;
    header.colorLimits.colorBlueMaximum = 65535.0;
  }
  if (intensity) {
    header.pointFields.intensityField = true;
    header.pointFields.intensityNodeType = e57::NumericalNodeType::Double;
    if (hasLimits) {
      header.intensityLimits.intensityMinimum = lo;
      header.intensityLimits.intensityMaximum = hi;
    }
  }
  if (returns) {
    header.pointFields.returnIndexField = true;
    header.pointFields.returnCountField = true;
  }
  if (stamps) {
    header.pointFields.timeStampField = true;
    header.pointFields.timeNodeType = e57::NumericalNodeType::Double;
  }
  return header;
}

int modeWrite(int argc, char **argv) {
  // argv: write out limits scans...
  std::string out = argv[2];
  std::string limits = argv[3];
  bool hasLimits = limits != "none";
  double lo = 0, hi = 0;
  if (hasLimits) {
    auto parts = split(limits, ',');
    lo = std::stod(parts[0]);
    hi = std::stod(parts[1]);
  }
  e57::Writer writer(out, e57::WriterOptions{});
  for (int a = 4; a < argc; a++) {
    auto parts = split(argv[a], '|');
    auto trans = split(parts[2], ',');
    std::string flags = parts[3];
    int64_t n = 0;
    auto rec = readBin(parts[1], n);
    auto header = makeHeader(parts[0], n, std::stod(trans[0]), std::stod(trans[1]),
                             std::stod(trans[2]), flags.find('c') != std::string::npos,
                             flags.find('i') != std::string::npos,
                             flags.find('r') != std::string::npos,
                             flags.find('t') != std::string::npos, hasLimits, lo, hi);
    e57::Data3DPointsDouble buffers(header);
    fillBuffers(buffers, rec, n, header.pointFields.colorRedField,
                header.pointFields.intensityField, header.pointFields.returnIndexField,
                header.pointFields.timeStampField);
    writer.WriteData3DData(header, buffers);
    std::cout << "scan " << parts[0] << " points=" << n << "\n";
  }
  writer.Close();
  return 0;
}

int modeSpherical(int argc, char **argv) {
  int64_t n = 0;
  auto rec = readBin(argv[3], n);
  e57::Writer writer(argv[2], e57::WriterOptions{});
  e57::Data3D header;
  header.name = "SphericalScan";
  header.pointCount = static_cast<size_t>(n);
  header.pose.rotation.w = 1.0;
  header.pointFields.sphericalRangeField = true;
  header.pointFields.sphericalAzimuthField = true;
  header.pointFields.sphericalElevationField = true;
  header.pointFields.pointRangeNodeType = e57::NumericalNodeType::Double;
  header.pointFields.angleNodeType = e57::NumericalNodeType::Double;
  e57::Data3DPointsDouble buffers(header);
  for (int64_t i = 0; i < n; i++) {
    buffers.sphericalRange[i] = rec[static_cast<size_t>(i) * 11 + 0];
    buffers.sphericalAzimuth[i] = rec[static_cast<size_t>(i) * 11 + 1];
    buffers.sphericalElevation[i] = rec[static_cast<size_t>(i) * 11 + 2];
  }
  writer.WriteData3DData(header, buffers);
  writer.Close();
  std::cout << "spherical points=" << n << "\n";
  return 0;
}

int modeInvalid(int argc, char **argv) {
  const int64_t n = 100;
  e57::Writer writer(argv[2], e57::WriterOptions{});
  e57::Data3D header;
  header.name = "InvalidFlagsScan";
  header.pointCount = static_cast<size_t>(n);
  header.pose.rotation.w = 1.0;
  header.pointFields.cartesianXField = true;
  header.pointFields.cartesianYField = true;
  header.pointFields.cartesianZField = true;
  header.pointFields.cartesianInvalidStateField = true;
  header.pointFields.pointRangeNodeType = e57::NumericalNodeType::Double;
  header.pointFields.colorRedField = true;
  header.pointFields.colorGreenField = true;
  header.pointFields.colorBlueField = true;
  header.pointFields.isColorInvalidField = true;
  header.pointFields.intensityField = true;
  header.pointFields.intensityNodeType = e57::NumericalNodeType::Double;
  header.pointFields.isIntensityInvalidField = true;
  header.intensityLimits.intensityMinimum = 0.0;
  header.intensityLimits.intensityMaximum = 10000.0;
  e57::Data3DPointsDouble buffers(header);
  for (int64_t i = 0; i < n; i++) {
    buffers.cartesianX[i] = 10.0 + i * 0.01;
    buffers.cartesianY[i] = 20.0;
    buffers.cartesianZ[i] = 5.0;
    buffers.colorRed[i] = 40000;
    buffers.colorGreen[i] = 30000;
    buffers.colorBlue[i] = 20000;
    buffers.intensity[i] = 2500.0;
    if (i < 5) {  // cartesian invalid with garbage coordinates
      buffers.cartesianInvalidState[i] = 1;
      buffers.cartesianX[i] = 999999.0;
    }
    if (i >= 10 && i < 15) buffers.isColorInvalid[i] = 1;
    if (i >= 20 && i < 25) buffers.isIntensityInvalid[i] = 1;
  }
  writer.WriteData3DData(header, buffers);
  writer.Close();
  std::cout << "invalid points=" << n << "\n";
  return 0;
}

void addPngImage(e57::Writer &writer, const std::string &name, const std::vector<char> &png) {
  e57::Image2D image;
  image.name = name;
  image.visualReferenceRepresentation.imageWidth = 4;
  image.visualReferenceRepresentation.imageHeight = 3;
  int64_t index = writer.NewImage2D(image);
  writer.WriteImage2DData(index, e57::ImagePNG, e57::ProjectionVisual,
                          const_cast<char *>(png.data()), 0, static_cast<int64_t>(png.size()));
}

int modeImages(int argc, char **argv) {
  int64_t n = 0;
  auto rec = readBin(argv[3], n);
  auto png = readFile(argv[4]);
  e57::Writer writer(argv[2], e57::WriterOptions{});
  const int64_t use = 200;
  auto header = makeHeader("ImagedScan", use, 0, 0, 0, true, true, true, true, true, 0.0, 10000.0);
  e57::Data3DPointsDouble buffers(header);
  fillBuffers(buffers, rec, use, true, true, true, true);
  writer.WriteData3DData(header, buffers);
  addPngImage(writer, "PanoA", png);
  addPngImage(writer, "PanoB", png);
  writer.Close();
  std::cout << "images fixture points=" << use << " images=2\n";
  return 0;
}

int modeImageOnly(int argc, char **argv) {
  auto png = readFile(argv[3]);
  e57::Writer writer(argv[2], e57::WriterOptions{});
  addPngImage(writer, "OnlyImage", png);
  writer.Close();
  std::cout << "imageonly images=1\n";
  return 0;
}

int modeEmpty(int argc, char **argv) {
  e57::Writer writer(argv[2], e57::WriterOptions{});
  auto header = makeHeader("EmptyScan", 0, 0, 0, 0, true, true, false, false, true, 0.0, 10000.0);
  e57::Data3DPointsDouble buffers(header);
  writer.WriteData3DData(header, buffers);
  writer.Close();
  std::cout << "empty written\n";
  return 0;
}

int modeLarge(int argc, char **argv) {
  const int64_t total = std::stoll(argv[3]);
  const int64_t chunk = 2'000'000;
  e57::Writer writer(argv[2], e57::WriterOptions{});
  auto header = makeHeader("LargeScan", total, 0, 0, 0, true, true, false, false, true, 0.0, 10000.0);
  int64_t index = writer.NewData3D(header);
  e57::Data3DPointsDouble buffers(header);
  auto cvWriter = writer.SetUpData3DPointsData(index, static_cast<size_t>(total), buffers);
  int64_t done = 0;
  while (done < total) {
    int64_t n = std::min(chunk, total - done);
    for (int64_t i = 0; i < n; i++) {
      int64_t g = done + i;
      buffers.cartesianX[i] = (g % 10000) * 0.05 + (g % 89) * 0.0007;
      buffers.cartesianY[i] = ((g / 10000) % 10000) * 0.05 + (g % 57) * 0.0009;
      buffers.cartesianZ[i] = (g % 977) * 0.01;
      buffers.colorRed[i] = static_cast<uint16_t>(g % 65536);
      buffers.colorGreen[i] = static_cast<uint16_t>((g * 7) % 65536);
      buffers.colorBlue[i] = static_cast<uint16_t>((g * 13) % 65536);
      buffers.intensity[i] = 1000.0 + (g % 4000);
    }
    cvWriter.write(static_cast<size_t>(n));
    done += n;
  }
  cvWriter.close();
  writer.Close();
  std::cout << "large points=" << total << "\n";
  return 0;
}

}  // namespace

int main(int argc, char **argv) {
  if (argc < 3) { std::cerr << "usage\n"; return 2; }
  std::string mode = argv[1];
  try {
    if (mode == "write") return modeWrite(argc, argv);
    if (mode == "spherical") return modeSpherical(argc, argv);
    if (mode == "invalid") return modeInvalid(argc, argv);
    if (mode == "images") return modeImages(argc, argv);
    if (mode == "imageonly") return modeImageOnly(argc, argv);
    if (mode == "empty") return modeEmpty(argc, argv);
    if (mode == "large") return modeLarge(argc, argv);
  } catch (const std::exception &exc) {
    std::cerr << "exception: " << exc.what() << "\n";
    return 1;
  }
  std::cerr << "unknown mode\n";
  return 2;
}
