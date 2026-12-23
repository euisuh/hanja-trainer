import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";

export async function shareBackup(json: string, filename = "hanja-progress.json") {
  if (Capacitor.isNativePlatform()) {
    const cacheFolder = `hanja-progress-${crypto.randomUUID()}`;
    const cachePath = `${cacheFolder}/${filename}`;
    const { uri } = await Filesystem.writeFile({ path: cachePath, recursive: true, data: json, directory: Directory.Cache, encoding: Encoding.UTF8 });
    try {
      await Share.share({ files: [uri] });
    } catch (error) {
      if (!(error instanceof Error && /cancel/iu.test(error.message))) throw error;
    } finally {
      try {
        await Filesystem.rmdir({ path: cacheFolder, directory: Directory.Cache, recursive: true });
      } catch { /* Cache cleanup must preserve the share outcome. */ }
    }
    return;
  }

  const file = new File([json], filename, { type: "application/json" });
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] });
    return;
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
