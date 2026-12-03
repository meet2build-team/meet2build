// The interface is in Bulgarian and the API answers in English (#67).
// Every screen translates API error messages through this one list.
const translations = new Map<string, string>([
  ["Email and password are required", "Попълни имейл и парола."],
  ["Invalid email address", "Имейлът не е валиден."],
  ["Password must be at least 6 characters", "Паролата трябва да е поне 6 знака."],
  ["Password does not meet the requirements", "Паролата не отговаря на изискванията."],
  ["Invalid email or password", "Грешен имейл или парола."],
  ["Email address is not confirmed", "Имейлът още не е потвърден. Провери пощата си за линка."],
  ["Registration is disabled", "Регистрацията в момента е изключена."],
  ["Too many requests", "Твърде много опити. Изчакай малко и опитай пак."],
  ["Unauthorized", "Трябва да влезеш отново."],
  ["Project not found", "Проектът не е намерен."],
  ["Project owner role required", "Само собственикът на проекта може да направи това."],
  ["Network error", "Няма връзка със сървъра. Опитай пак."],
    ["Project name must be a nonempty string", "Въведи име на проекта."],
  ["Project name must be at most 255 characters", "Името може да е най-много 255 знака."],
  ["Meeting title must be a nonempty string", "Въведи заглавие на срещата."],
  ["Meeting title must be at most 255 characters", "Заглавието може да е най-много 255 знака."],
  ["Invalid project ID", "Проектът не е намерен."],
  ["Meeting not found", "Срещата не е намерена."],
  ["Invalid meeting ID", "Срещата не е намерена."],
  ["full_text must be a nonempty string", "Транскрипцията не може да е празна."],
  ["full_text must be at most 500000 characters", "Текстът е твърде дълъг: най-много 500 000 знака."],
  ["Invalid transcript data", "Текстът не можа да се запише. Провери го и опитай пак."],
  ["Transcript version conflict", "Някой друг е записал по-нова версия. Зареди я и опитай пак."],
  ["Invalid file ID", "Каченият файл не е намерен. Качи го отново."],
  ["Uploaded audio file not found", "Каченият запис не е намерен. Качи го отново."],
  ["Audio exceeds the 25 MB transcription limit", "Записът е над 25 MB и не може да се транскрибира."],
  ["Audio size does not match its registration", "Каченият запис не съвпада с регистрацията си. Качи го отново."],
  ["Could not download audio", "Записът не можа да се изтегли от хранилището. Опитай пак."],
  ["Transcription provider could not process the audio", "Услугата за транскрипция не успя да обработи записа. Опитай пак след малко."],
  ["Transcription provider returned an invalid result", "Услугата за транскрипция върна неразбираем отговор. Опитай пак."],
  ["Transcription is not configured", "Транскрипцията не е настроена на сървъра (липсва GROQ_API_KEY)."],
  ["Transcription timed out", "Транскрипцията отне твърде дълго. Опитай пак."],
  ["Invalid transcription language", "Избраният език не се поддържа."],
  ["Project access denied", "Нямаш достъп до този проект."],
  ["Uploaded file not found", "Каченият файл не е намерен. Качи го отново."],
  ["The uploaded file must be TXT", "Каченият файл трябва да е TXT."],
  ["TXT content must not be empty", "TXT файлът е празен."],
  ["TXT content must be at most 500000 characters", "Текстът е твърде дълъг: най-много 500 000 знака."],
  ["TXT file must contain valid UTF-8 text", "Файлът трябва да е запазен с кодиране UTF-8."],
  ["TXT content must not contain null characters", "Файлът съдържа непозволени знаци."],
  ["File size does not match its registration", "Каченият файл не съвпада с регистрацията си. Качи го отново."],
  ["Could not download the uploaded TXT file", "Файлът не можа да се прочете от хранилището. Опитай пак."],
  ["Reading the TXT file was cancelled or timed out", "Четенето на файла отне твърде дълго. Опитай пак."],
  ["Invalid meeting or file ID", "Срещата или файлът не са намерени."],
]);

export function translateApiError(message: unknown) {
  const translated =
    typeof message === "string" ? translations.get(message) : undefined;
  return translated ?? "Нещо се обърка. Опитай пак.";
}