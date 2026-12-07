package expo.modules.lyradownloads;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;

/** Owns source validation and pending -> published/removed transitions independently of Android UI. */
public final class PdfDownloadWriter {
  private static final long MAX_PDF_BYTES = 128L * 1024L * 1024L;
  private static final int BUFFER_BYTES = 64 * 1024;
  private static final int MAX_STEM_CODE_POINTS = 60;

  public interface Destination {
    String create(String filename) throws Exception;
    OutputStream open(String uri) throws Exception;
    void publish(String uri) throws Exception;
    void delete(String uri) throws Exception;
  }

  private PdfDownloadWriter() {}

  public static String save(String sourceUri, String filename, File[] allowedRoots, Destination store)
      throws Exception {
    URI uri = new URI(sourceUri);
    if (!"file".equals(uri.getScheme()) || uri.getAuthority() != null
        || uri.getQuery() != null || uri.getFragment() != null) {
      throw new IOException("Invalid PDF source");
    }
    File source = new File(uri).getCanonicalFile();
    boolean owned = false;
    for (File root : allowedRoots) {
      if (source.getPath().startsWith(root.getCanonicalPath() + File.separator)) owned = true;
    }
    if (!owned || !source.isFile() || source.length() < 5 || source.length() > MAX_PDF_BYTES) {
      throw new IOException("Invalid PDF source");
    }

    // Validate PDF bytes before inserting a public record. Only app-owned files are accepted.
    String destination = null;
    try {
      try (FileInputStream input = new FileInputStream(source)) {
        byte[] header = new byte[5];
        if (input.read(header) != header.length
            || !"%PDF-".equals(new String(header, StandardCharsets.US_ASCII))) {
          throw new IOException("Invalid PDF source");
        }
        destination = store.create(safeFilename(filename));
        try (OutputStream output = store.open(destination)) {
          if (output == null) throw new IOException("Downloads unavailable");
          output.write(header);
          byte[] buffer = new byte[BUFFER_BYTES];
          long total = header.length;
          int count;
          while ((count = input.read(buffer)) != -1) {
            total += count;
            if (total > MAX_PDF_BYTES) throw new IOException("Invalid PDF size");
            output.write(buffer, 0, count);
          }
          output.flush();
        }
      }
      // Both streams must close successfully before the public record becomes visible.
      store.publish(destination);
      return destination;
    } catch (Exception failure) {
      if (destination != null) {
        try {
          store.delete(destination);
        } catch (Exception cleanupFailure) {
          // Preserve the failure. Android also expires abandoned IS_PENDING records.
          failure.addSuppressed(cleanupFailure);
        }
      }
      throw failure;
    }
  }

  private static String safeFilename(String filename) {
    String basename = filename.replace('\\', '/');
    basename = basename.substring(basename.lastIndexOf('/') + 1);
    String stem = basename.replaceFirst("\\.[A-Za-z0-9]{1,10}$", "")
        .replaceAll("[<>:\"/\\\\|?*\\p{Cntrl}]+", "-")
        .replaceAll("\\s+", "-")
        .replaceAll("-+", "-")
        .replaceAll("^[. ]+|[. ]+$", "");
    if (stem.isEmpty()) stem = "lyra-download";
    int count = stem.codePointCount(0, stem.length());
    if (count > MAX_STEM_CODE_POINTS) {
      stem = stem.substring(0, stem.offsetByCodePoints(0, MAX_STEM_CODE_POINTS));
    }
    return stem + ".pdf";
  }
}
