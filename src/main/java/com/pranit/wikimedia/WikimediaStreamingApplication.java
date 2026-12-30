package com.pranit.wikimedia;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

@SpringBootApplication
@ConfigurationPropertiesScan
public class WikimediaStreamingApplication {

	public static void main(String[] args) {
		SpringApplication.run(WikimediaStreamingApplication.class, args);
	}

}
