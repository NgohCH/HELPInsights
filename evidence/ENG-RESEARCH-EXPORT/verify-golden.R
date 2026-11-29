# Run from an extracted synthetic golden bundle.
source("import.R", encoding = "UTF-8")
expected <- data.frame(
  participant_key = c(rep("92d03b12-c730-4d25-9ec8-5713c1fa8547", 2), "afbf17a3-e53e-4b74-ade3-52a75caba2b4"),
  wave = c(1, 2, 1),
  survey_version_id = c("2723e467-b8a1-4c17-a329-3d91bce00bfc", "f19ba13e-c880-4b53-ba76-42982d53edd9", "2723e467-b8a1-4c17-a329-3d91bce00bfc"),
  arm = c(2, 2, 1), clarity = c(4, NA, NA), difficulty = c(2, 1, NA),
  hours = c(0, 2.5, NA), clarity_sum = c(8, NA, NA), clarity_avg = c(4, 5, NA)
)
check_values <- function(actual) {
  stopifnot(identical(names(actual), names(expected)))
  for (name in names(expected)) {
    actual_column <- actual[[name]]
    if (is.character(actual_column)) actual_column <- trimws(actual_column)
    stopifnot(isTRUE(all.equal(actual_column, expected[[name]], check.attributes = FALSE)))
  }
}
check_values(research[names(expected)])
stopifnot(identical(as.character(research$arm_label), c("Workshop", "Workshop", "Seminar")))
sav <- foreign::read.spss("research.sav", to.data.frame = TRUE, use.value.labels = FALSE)
check_values(sav)
stopifnot(identical(unname(attr(sav, "variable.labels")["clarity_sum"]), "Clarity total"))
cat(R.version.string, "/ foreign", as.character(packageVersion("foreign")), "/ CSV and SAV agree on all 27 golden cells.\n")
setwd("../empty")
source("import.R", encoding = "UTF-8")
empty_sav <- foreign::read.spss("research.sav", to.data.frame = TRUE, use.value.labels = FALSE)
stopifnot(identical(dim(empty_sav), c(0L, 9L)), identical(names(empty_sav), names(expected)))
stopifnot(identical(dim(research), c(0L, 10L)), identical(names(research), c(names(expected), "arm_label")))
cat("Empty CSV, R and SAV retain their dictionaries and contain zero observations.\n")
setwd("../extreme")
source("import.R", encoding = "UTF-8")
large_sav <- foreign::read.spss("research.sav", to.data.frame = TRUE, use.value.labels = FALSE)
for (data in list(research, large_sav)) {
  stopifnot(identical(data$large_mean, c(1e308, 0, 1e308 / 3)))
  stopifnot(identical(data$large_sum, c(NA_real_, NA_real_, 1e308)))
}
cat("Extreme positive and opposite-signed means and a cancellation sum agree across R, CSV and SAV.\n")
