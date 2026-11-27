// Dump an E57 file with the SimpleReader: per-scan header facts + points to CSV.
#include <cstdio>
#include <iostream>
#include <E57Format/E57SimpleReader.h>
int main(int argc, char **argv) {
  e57::Reader reader(argv[1], e57::ReaderOptions{});
  int64_t scans = reader.GetData3DCount();
  std::cout << "scans=" << scans << " images=" << reader.GetImage2DCount() << "\n";
  for (int64_t s = 0; s < scans; s++) {
    e57::Data3D header;
    reader.ReadData3D(s, header);
    auto &f = header.pointFields;
    std::printf("scan %lld name=%s points=%zu pose_t=(%.3f,%.3f,%.3f) cart=%d sph=%d color=%d int=%d ret=%d ts=%d intLimits=[%.4f,%.4f]\n",
                (long long)s, header.name.c_str(), header.pointCount,
                header.pose.translation.x, header.pose.translation.y, header.pose.translation.z,
                f.cartesianXField ? 1 : 0, f.sphericalRangeField ? 1 : 0, f.colorRedField ? 1 : 0,
                f.intensityField ? 1 : 0, f.returnIndexField ? 1 : 0, f.timeStampField ? 1 : 0,
                header.intensityLimits.intensityMinimum, header.intensityLimits.intensityMaximum);
    if (argc > 2 && std::string(argv[2]) == "points") {
      e57::Data3DPointsDouble buf(header);
      auto cv = reader.SetUpData3DPointsData(s, header.pointCount, buf);
      size_t got = 0;
      while (auto n = cv.read()) got += n;
      cv.close();
      for (size_t i = 0; i < header.pointCount; i++) {
        std::printf("%.17g,%.17g,%.17g,%d,%d,%d,%.17g,%d,%d,%.17g\n",
                    buf.cartesianX ? buf.cartesianX[i] : 0.0,
                    buf.cartesianY ? buf.cartesianY[i] : 0.0,
                    buf.cartesianZ ? buf.cartesianZ[i] : 0.0,
                    buf.colorRed ? buf.colorRed[i] : -1,
                    buf.colorGreen ? buf.colorGreen[i] : -1,
                    buf.colorBlue ? buf.colorBlue[i] : -1,
                    buf.intensity ? buf.intensity[i] : -1.0,
                    buf.returnIndex ? buf.returnIndex[i] : -1,
                    buf.returnCount ? buf.returnCount[i] : -1,
                    buf.timeStamp ? buf.timeStamp[i] : -1.0);
      }
    }
  }
  reader.Close();
  return 0;
}
