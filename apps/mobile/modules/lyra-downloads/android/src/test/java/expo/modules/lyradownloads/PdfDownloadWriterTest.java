package expo.modules.lyradownloads;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;

/** JVM contract tests: run with javac/java; no Android SDK or mocked filesystem required. */
public final class PdfDownloadWriterTest {
  private static final byte[] PDF = "%PDF-1.7\nexample\n%%EOF".getBytes(StandardCharsets.US_ASCII);

  private static final class Store implements PdfDownloadWriter.Destination {
    final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    String filename;
    boolean created;
    boolean published;
    boolean deleted;
    String failure;

    public String create(String name) throws Exception {
      if ("create".equals(failure)) throw new IOException("create failed");
      filename = name;
      created = true;
      return "content://media/external/downloads/1";
    }

    public OutputStream open(String uri) throws Exception {
      if ("open".equals(failure)) throw new IOException("open failed");
      return new OutputStream() {
        public void write(int value) throws IOException {
          if ("copy".equals(failure)) throw new IOException("copy failed");
          bytes.write(value);
        }
        public void close() throws IOException {
          if ("close".equals(failure)) throw new IOException("close failed");
        }
      };
    }

    public void publish(String uri) throws Exception {
      if ("publish".equals(failure)) throw new IOException("publish failed");
      published = true;
    }

    public void delete(String uri) { deleted = true; }
  }

  public static void main(String[] args) throws Exception {
    File root = Files.createTempDirectory("lyra-pdf-test-").toFile();
    File cache = new File(root, "cache");
    check(cache.mkdir(), "cache created");
    File source = new File(cache, "download.pdf");
    Files.write(source.toPath(), PDF);
    File[] roots = { cache };
    try {
      Store success = new Store();
      String uri = PdfDownloadWriter.save(source.toURI().toString(), "../../a:b?.zip", roots, success);
      check(uri.startsWith("content://"), "returns public content URI");
      check(success.published && !success.deleted, "publishes completed file only");
      check(Arrays.equals(PDF, success.bytes.toByteArray()), "stream preserves PDF bytes");
      check(success.filename.equals("a-b-.pdf"), "sanitizes path and fixes PDF suffix");

      for (String phase : new String[] { "create", "open", "copy", "close", "publish" }) {
        Store store = new Store();
        store.failure = phase;
        expectFailure(() -> PdfDownloadWriter.save(source.toURI().toString(), "x.pdf", roots, store));
        check(!store.published, phase + ": incomplete file never published");
        check(!store.created || store.deleted, phase + ": pending file removed");
      }

      File sibling = new File(root, "cache-other.pdf");
      Files.write(sibling.toPath(), PDF);
      for (String invalid : new String[] {
        sibling.toURI().toString(), "https://example.test/private.pdf", "content://private/1",
        source.toURI().toString() + "?query=1", new File(cache, "../cache-other.pdf").toURI().toString()
      }) {
        Store store = new Store();
        expectFailure(() -> PdfDownloadWriter.save(invalid, "x.pdf", roots, store));
        check(!store.created, "invalid source rejected before public insert");
      }
      Files.delete(sibling.toPath());

      Files.write(source.toPath(), "not a PDF".getBytes(StandardCharsets.US_ASCII));
      Store invalidContent = new Store();
      expectFailure(() -> PdfDownloadWriter.save(source.toURI().toString(), "x.pdf", roots, invalidContent));
      check(!invalidContent.created, "non-PDF source rejected before insert");
      System.out.println("PdfDownloadWriter: 12 native contract scenarios passed");
    } finally {
      Files.deleteIfExists(source.toPath());
      Files.deleteIfExists(cache.toPath());
      Files.deleteIfExists(root.toPath());
    }
  }

  private interface Action { void run() throws Exception; }
  private static void expectFailure(Action action) throws Exception {
    try { action.run(); } catch (Exception expected) { return; }
    throw new AssertionError("Expected failure");
  }
  private static void check(boolean condition, String label) {
    if (!condition) throw new AssertionError(label);
  }
}
