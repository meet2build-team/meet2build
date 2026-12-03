import { createClient } from "@/lib/supabase/client";

export type MeetingFileFormat = "wav" | "mp3" | "txt";

export type UploadStep = "register" | "upload" | "confirm";

export type UploadResult =
  | { ok: true; fileId: string }
  | { ok: false; step: UploadStep; message: string };

// The limit of the meeting-files bucket and of register_meeting_file.
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

// register_meeting_file accepts names of at most 255 characters.
export const MAX_FILE_NAME_LENGTH = 255;

const CONTENT_TYPES: Record<MeetingFileFormat, string> = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  txt: "text/plain",
};

// Stores a file with a meeting in three steps, all in the browser (#28):
// 1. register_meeting_file reserves a storage path for the file,
// 2. the file is uploaded to the meeting-files bucket at that path,
// 3. confirm_meeting_file_upload checks the object and marks it uploaded.
// onStep reports each step as it starts, so the screen can show progress.
export async function uploadMeetingFile(
  meetingId: string,
  file: File,
  format: MeetingFileFormat,
  onStep: (step: UploadStep) => void,
): Promise<UploadResult> {
  const supabase = createClient();

  onStep("register");
  let fileId = "";
  let storagePath = "";
  try {
    const { data, error } = await supabase
      .rpc("register_meeting_file", {
        p_meeting_id: meetingId,
        p_original_name: file.name,
        p_format: format,
        p_size_bytes: file.size,
      })
      .single();
    if (error || !data) {
      return { ok: false, step: "register", message: registerMessage(error?.code) };
    }
    ({ file_id: fileId, storage_path: storagePath } = data as {
      file_id: string;
      storage_path: string;
    });
  } catch {
    return { ok: false, step: "register", message: NETWORK_MESSAGE };
  }

  onStep("upload");
  try {
    const { error } = await supabase.storage
      .from("meeting-files")
      .upload(storagePath, file, { contentType: CONTENT_TYPES[format], upsert: false });
    if (error) {
      return {
        ok: false,
        step: "upload",
        message: "Файлът не се качи. Провери връзката и опитай пак.",
      };
    }
  } catch {
    return { ok: false, step: "upload", message: NETWORK_MESSAGE };
  }

  onStep("confirm");
  try {
    const { error } = await supabase
      .rpc("confirm_meeting_file_upload", { p_file_id: fileId })
      .single();
    if (error) {
      return { ok: false, step: "confirm", message: confirmMessage(error.code) };
    }
  } catch {
    return { ok: false, step: "confirm", message: NETWORK_MESSAGE };
  }

  return { ok: true, fileId };
}

const NETWORK_MESSAGE = "Няма връзка със сървъра. Опитай пак.";

function registerMessage(code: string | undefined) {
  if (code === "42501") return "Нямаш достъп до тази среща.";
  if (code === "22023") return "Файлът не е приет: провери формата, името и размера му.";
  return "Файлът не можа да се регистрира. Опитай пак.";
}

// PT409: the upload window passed or the object does not match the
// registration. PT410: the confirmation window passed. Both need a new upload.
function confirmMessage(code: string | undefined) {
  if (code === "PT409" || code === "PT410") {
    return "Качването не се потвърди. Качи файла отново.";
  }
  if (code === "42501") return "Нямаш достъп до този файл.";
  return "Качването не се потвърди. Опитай пак.";
}
